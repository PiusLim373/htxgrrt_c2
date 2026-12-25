"""Route runs: C2 sends a planned route, follows it through the robot's status, recovers a map
switch that did not converge, takes POI photos on arrival, and keeps every run in Mongo `runs`.

Runs change only on the event loop; status from the MQTT thread hops onto it. A run is
waiting -> sending -> executing [-> waiting -> sending ... | -> recovering -> waiting ...]
[-> photos] -> completed, or ends cancelled / errored / rejected. Traffic (traffic.py) decides
when a waiting run sends its next part.
"""

import asyncio
import copy
import logging
import math
import time
import uuid

from c2_fleet import traffic
from c2_fleet.commands import TIMEOUTS, CommandTimeout, GatewayDown, blocker
from c2_fleet.photos import PhotoTokens
from c2_fleet.pins import display_name, yaw_to_quaternion
from c2_fleet.planner import AT_PIN_M, STOP_KEYS, crossings_of, preview
from c2_fleet.recovery import carry, crossing_into, try_pose

log = logging.getLogger('c2_fleet.runs')

ACTIVE = ('sending', 'executing', 'waiting', 'recovering', 'photos')
FINAL = ('completed', 'cancelled', 'errored', 'rejected')
# Only for robots that publish no walking_enabled
NOT_STANDING = {'damping': 'lying limp (damping)', 'lie_down': 'lying down', 'sit': 'sitting'}

RECOVER_TRIES = 3
RECOVER_FIRST_SEC = 0.3
RECOVER_RETRY_SEC = 1.2
# Time for the robot's status to show it free again, so the resend is not refused as busy
RECOVER_SETTLE_SEC = 1.5
PENDING_WAIT_SEC = 10.0
PENDING_POLL_SEC = 0.2
# Replacing a route: how long the robot gets to leave navigating after the cancel
REPLACE_SETTLE_SEC = 10.0
BUSY_NAV = ('navigating', 'map_switching')
LAST_RUN_SEC = 60.0
EVENTS_KEPT = 20
ARRIVED_M = 0.5
WAIT_WARN_SEC = 30.0
# Hold / clear plans: at most one per robot this often
HOLD_RETRY_SEC = 5.0
# A clear plan's time to show in the robot's status
CLEAR_SETTLE_SEC = 2.0
# Robot states a blocked run's robot gets a hold plan in (it shows WAITING after)
HOLD_FROM = ('idle', 'canceled', 'navigation_failed', 'charging')

NOT_STOPPED = 'The old route was cancelled, but the robot did not stop in time: send again.'
ROUTE_CHANGED = 'The route changed since you reviewed it: review it again'
DROPPED = 'The robot is no longer running this route (navplan {id}).'
RESTARTED = 'c2_fleet restarted'
ALREADY_RUNNING = 'The robot already has a route running: cancel it first.'
NOT_LOCALIZED = 'The robot is not localized. Relocalize it first.'
PAUSED = 'The robot is paused: unpause it first.'
AT_STATION = 'The robot is at a station: release it first.'
ON_MISSION = 'The robot is on mission {label}: pause or cancel the mission first.'
NO_CAMERAS = 'This robot has no cameras.'
AT_CHARGER = 'The robot is already at '
NO_CHARGERS = 'This graph has no Charger pins.'
NO_FREE_CHARGER = 'No free charger: every charger is in use or booked.'
NOT_WANTED = 'Not needed any more.'
NO_POSITION = 'The robot has no position on a map of this route.'
NO_REST = 'Map switch did not localize, and C2 could not tell which switch the robot was ' \
          'crossing. Relocalize it and send the route again.'
NOT_READY_AFTER = ('Localized again, but the robot is paused or not in walking mode: send the '
                   'route again.')

# origin of a run that takes a robot back to a charger by itself (returns.py)
RETURN = 'return'

RUN_SEVERITY = {'errored': 'error', 'rejected': 'error', 'recovering': 'warning'}

VIEW_KEYS = ('run_id', 'robot_id', 'graph_id', 'target', 'mode', 'stops', 'legs', 'state',
             'navplan_id', 'waypoint_index', 'waypoint_count', 'message', 'photo',
             'created_at', 'ended_at', 'priority', 'stop_index', 'wait', 'detour', 'origin',
             'mission_id', 'visit', 'lost')


def not_walking(status):
    """Why a route can't move the robot from its locomotion mode, or None."""
    walking = status.get('walking_enabled')
    mode = status.get('robot_mode')
    if walking is None:
        lying = NOT_STANDING.get(mode)
        return f'The robot is {lying}: stand it up first.' if lying else None
    if walking:
        return None
    return (f'The robot is not in walking mode ({mode or "no robot state"}): make it WALK from '
            'the robot UI.')


class RunRefused(Exception):
    """C2 will not start (or plan) this run; the message says why."""


def yaw_of(q):
    if not isinstance(q, dict):
        return None
    try:
        x, y, z, w = (float(q.get(k, 0)) for k in ('x', 'y', 'z', 'w'))
    except (TypeError, ValueError):
        return None
    return math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))


def robot_pose(status):
    """{map, x, y, yaw} from a RobotMainStatus dict, or None."""
    if not isinstance(status, dict) or not status.get('current_map_id'):
        return None
    pose = status.get('pose') or {}
    p = pose.get('position') or {}
    try:
        x, y = float(p['x']), float(p['y'])
    except (KeyError, TypeError, ValueError):
        return None
    yaw = yaw_of(pose.get('orientation'))
    if not all(v is not None and math.isfinite(v) for v in (x, y, yaw)):
        return None
    return {'map': status['current_map_id'], 'x': x, 'y': y, 'yaw': yaw}


def plan_ok(reply):
    return reply is not None and bool(reply.get('success'))


def here_waypoint(pose):
    """A one-waypoint route where the robot stands (the robot skips nav2 for it)."""
    return {'id': 1, 'name': 'here', 'map_id': pose['map'], 'type': 'simple',
            'pose': {'position': {'x': pose['x'], 'y': pose['y'], 'z': 0.0},
                     'orientation': yaw_to_quaternion(pose['yaw'])}}


class RunExecutor:

    def __init__(self, registry, gateway, graphs, collection=None, tokens=None,
                 sleep=asyncio.sleep, clock=time.time, event_log=None, startup_grace=0.0):
        self._registry = registry
        self._gw = gateway
        self.graphs = graphs
        self._col = collection
        self.tokens = tokens or PhotoTokens()
        self._sleep = sleep
        self._clock = clock
        self._loop = None
        self._active = {}    # robot_id -> run
        self._last = {}      # robot_id -> its last ended run
        self._tasks = set()
        self._last_navplan_id = 0
        # EventLog (or None): every run event is also a log entry
        self.event_log = event_log
        self._index = None       # the last traffic tick's GraphIndex
        self._held = {}          # key -> robot_id, from the last tick
        self._moving = set()     # robots C2 is starting a Staging move for
        self._standoffs = set()  # standoffs already warned about
        # robot_id -> {ids, at}: a run ended with the robot maybe still in C2's WAITING; ids =
        # the run's navplans, at = last clear plan. Memory only.
        self._unwait = {}
        # robot_id -> {label, state} of the mission it is on, or None (set by MissionEngine)
        self.mission_of = lambda _robot_id: None
        # An operator sends this robot somewhere or stops it (set by AutoReturn)
        self.on_operator = lambda _robot_id: None
        # No traffic right after a start: robots' first statuses (poses) are not in yet
        self._grace = startup_grace
        self._ready_at = 0.0

    # -- lifecycle -------------------------------------------------------------

    async def load(self):
        """Bind to the running loop; pick up runs a previous c2_fleet left going."""
        self._loop = asyncio.get_running_loop()
        self._ready_at = self._clock() + self._grace
        if self._col is None:
            return
        for doc in self._col.find({'state': {'$in': list(ACTIVE)}}):
            run = self._from_doc(doc)
            if run['state'] in ('executing', 'waiting') and run['robot_id'] not in self._active:
                self._active[run['robot_id']] = run
                log.info('run %s resumed (navplan %s)', run['run_id'], run['navplan_id'])
            else:
                self._end(run, 'errored', RESTARTED)

    async def idle(self):
        """Wait until no recovery or photo step is running (tests)."""
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)

    def _spawn(self, coro):
        task = self._loop.create_task(coro)
        self._tasks.add(task)

        def done(t):
            self._tasks.discard(t)
            if not t.cancelled() and t.exception():
                log.error('run step failed', exc_info=t.exception())
        task.add_done_callback(done)

    def _hop(self, fn, *args):
        """Run fn on the loop: now when already there, else scheduled from this thread."""
        loop = self._loop
        if loop is None:
            return
        try:
            here = asyncio.get_running_loop()
        except RuntimeError:
            here = None
        if here is loop:
            fn(*args)
            return
        try:
            loop.call_soon_threadsafe(fn, *args)
        except RuntimeError:   # loop closed at shutdown
            pass

    # -- registry hooks (any thread) -------------------------------------------

    def on_status(self, robot_id, status, _now=None):
        self._hop(self._status, robot_id, status)

    def on_connection(self, robot_id, state):
        self._hop(self._connection, robot_id, state)

    # -- planning ----------------------------------------------------------------

    def plan(self, robot_id, target_pin_id):
        """Both previews to the target for the robot's live pose (blocking: call off the loop)."""
        view = self._registry.get(robot_id, time.time())
        reason = blocker(view, 'navplan')
        if reason:
            raise RunRefused(reason)
        return self._preview(view, target_pin_id)[1]

    def _preview(self, view, target_pin_id):
        graph = self.graphs.active_graph()
        if not graph:
            raise RunRefused('no active graph')
        robot = robot_pose(view.get('status'))
        return graph, preview(graph, robot, target_pin_id, self.graphs.grid_for,
                              self.graphs.map_label)

    # -- start ---------------------------------------------------------------------

    def _refuse_on_mission(self, robot_id):
        m = self.mission_of(robot_id)
        if m and m['state'] == 'running':
            raise RunRefused(ON_MISSION.format(label=m['label']))

    async def start(self, robot_id, target_pin_id, mode, photos, expect_stops, priority=50,
                    replace=False, mission_id=None, visit=None, origin='operator', wanted=None):
        """Replan, check, queue, send what traffic allows now. The run view (it may be waiting,
        or already have ended rejected). replace: cancel the robot's current route once the new
        one checks out. expect_stops None: whatever way is planned. mission_id, visit: which Go to of which
        mission it is for. A robot returning to a charger is always free to take. wanted(): False
        when nobody needs this run any more."""
        if mode not in ('to', 'through'):
            raise RunRefused(f'unknown route mode {mode}')
        if mission_id is None:
            self._refuse_on_mission(robot_id)
        view = self._robot(robot_id)
        reason = blocker(view, 'navplan')
        if reason:
            raise RunRefused(reason)
        if robot_id in self._active and not replace and not self.returning(robot_id):
            raise RunRefused(ALREADY_RUNNING)
        status = view.get('status') or {}
        if status.get('localization_status') != 'localized':
            raise RunRefused(NOT_LOCALIZED)
        reason = not_walking(status)
        if reason:
            raise RunRefused(reason)
        if status.get('is_paused'):
            raise RunRefused(PAUSED)
        if status.get('navigation_state') == 'station':
            raise RunRefused(AT_STATION)
        if photos and not view.get('cameras'):
            raise RunRefused(NO_CAMERAS)

        graph, pv = await asyncio.to_thread(self._preview, view, target_pin_id)
        plan = pv[mode]
        if not plan['ok']:
            raise RunRefused(plan['reason'])
        if expect_stops is not None and [s['id'] for s in plan['stops']] != list(expect_stops):
            raise RunRefused(ROUTE_CHANGED)
        target = next(p for p in graph['pins'] if p['id'] == target_pin_id)
        name = plan['stops'][-1]['name']
        if photos and (target.get('type') != 'action' or target.get('source') == 'mapping'):
            raise RunRefused(f'{name} is not a route Point of Interest: photos are taken only '
                             'at those.')
        fp = None
        if mode == 'to':
            fp = await asyncio.to_thread(self._footprint, graph, status, plan['stops'])
        if mission_id is None and origin == 'operator':
            self.on_operator(robot_id)
        if replace or (origin != RETURN and self.returning(robot_id)):
            await self._clear_route(robot_id, f'Replaced by a new route to {name}.')
        if robot_id in self._active:   # another start won while this one planned
            raise RunRefused(ALREADY_RUNNING)
        if wanted is not None and not wanted():
            raise RunRefused(NOT_WANTED)

        run = self._new_run(robot_id, graph, target_pin_id, name, mode, plan,
                            target_pin_id if photos else None, priority,
                            'mission' if mission_id else origin, fp)
        run.update(mission_id=mission_id, visit=visit)
        self._active[robot_id] = run
        self._unwait.pop(robot_id, None)
        self._save(run)
        mine = self.traffic_tick(await_robot=robot_id)
        if mine is not None:
            await mine
        return self.view(run)

    async def charge(self, robot_id, origin='operator', priority=50, wanted=None):
        """Through the graph to the nearest charger no other robot sits on, holds or is heading to."""
        view = self._robot(robot_id)
        reason = blocker(view, 'navplan')
        if reason:
            raise RunRefused(reason)
        graph = self.graphs.active_graph()
        if not graph:
            raise RunRefused('no active graph')
        raw = graph.get('pins') or []
        chargers = [p for p in raw if p.get('type') == 'charger']
        if not chargers:
            raise RunRefused(NO_CHARGERS)
        me = robot_pose(view.get('status'))
        if me:
            for c in chargers:
                if c['map'] == me['map'] and math.hypot(c['x'] - me['x'], c['y'] - me['y']) < AT_PIN_M:
                    raise RunRefused(f'{AT_CHARGER}{display_name(c, raw)}.')
        taken = self._chargers_taken(robot_id, graph, chargers)
        free = [c['id'] for c in chargers if c['id'] not in taken]
        if not free:
            raise RunRefused(NO_FREE_CHARGER)

        def best_plan():
            best = None
            for cid in free:
                plan = self._preview(view, cid)[1]['through']
                if plan['ok'] and (best is None or plan['length_m'] < best[1]['length_m']):
                    best = (cid, plan)
            return best
        best = await asyncio.to_thread(best_plan)
        if best is None:
            raise RunRefused(NO_FREE_CHARGER)
        cid, plan = best
        return await self.start(robot_id, cid, 'through', False, [s['id'] for s in plan['stops']],
                                priority=priority, origin=origin, wanted=wanted)

    def _chargers_taken(self, robot_id, graph, chargers):
        """Charger ids another robot stands on, holds in traffic, or has a run to."""
        taken = {r['target']['pin_id'] for rid, r in self._active.items() if rid != robot_id}
        index = traffic.GraphIndex(graph)
        held = {k for k, rid in self._held.items() if rid != robot_id}
        others = [robot_pose(v.get('status')) for v in self._registry.snapshot(time.time())
                  if v['robot_id'] != robot_id and v.get('online')]
        for c in chargers:
            if index.key_of_pin(c['id']) in held:
                taken.add(c['id'])
            for o in others:
                if o and o['map'] == c['map'] and math.hypot(o['x'] - c['x'], o['y'] - c['y']) < AT_PIN_M:
                    taken.add(c['id'])
        return taken

    def _new_run(self, robot_id, graph, target_pin_id, name, mode, plan, photo_pin_id, priority,
                 origin, fp):
        return {
            'run_id': uuid.uuid4().hex, 'robot_id': robot_id, 'graph_id': graph['graph_id'],
            'maps': list(graph['maps']), 'target': {'pin_id': target_pin_id, 'name': name},
            'mode': mode, 'stops': plan['stops'], 'legs': plan['legs'],
            'waypoints': plan['waypoints'],
            'crossings': crossings_of(plan['stops']),
            'state': 'waiting', 'navplan_id': None, 'navplan_ids': [], 'waypoint_index': -1,
            'waypoint_count': len(plan['waypoints']), 'message': '',
            'photo_pin_id': photo_pin_id, 'photo': None, 'events': [],
            'created_at': self._clock(), 'ended_at': None, 'saw_switch': False,
            'switch_told': False, 'switch_from': None, 'nav_pose': None, 'seen_paused': False,
            'seen_navplan': False,
            'priority': priority, 'origin': origin, 'stop_index': 0, 'part_from': 0,
            'part_to': None, 'wp_stops': [], 'wait': None, 'waited_at': None, 'warned': False,
            'detour': None, 'footprint': fp, 'foot_index': 0, 'busy': False,
            'hold_ids': [], 'held_at': None, 'hold_warned': False, 'mission_id': None,
            'visit': None, 'lost': False,
        }

    def _footprint(self, graph, status, stops):
        """Go to: the keys C2 guesses the robot's own path crosses (blocking: off the loop)."""
        robot = robot_pose(status)
        if robot is None:
            return []
        return traffic.footprint(traffic.GraphIndex(graph), robot, stops, self.graphs.grid_for)

    def _next_navplan_id(self):
        # Epoch ms, as the robot expects; never repeats within this process
        self._last_navplan_id = max(int(self._clock() * 1000), self._last_navplan_id + 1)
        return self._last_navplan_id

    async def _send(self, run, waypoints, end_action, refused, refused_state):
        """Send waypoints as a new navplan of `run`; True when the robot took it."""
        navplan_id = self._next_navplan_id()
        run['navplan_ids'].append(navplan_id)
        run.update(navplan_id=navplan_id, waypoints=waypoints, waypoint_index=-1,
                   waypoint_count=len(waypoints), saw_switch=False, switch_told=False,
                   switch_from=None, nav_pose=None, seen_navplan=False)
        self._save(run)
        args = {'navplan_id': navplan_id, 'waypoints': waypoints, 'end_action': end_action}
        if run['mission_id']:
            det = run.get('detour')
            args['mission'] = {
                'mission_id': run['mission_id'], 'visit': run['visit'],
                'last': run['part_to'] == len(run['stops']) - 1
                and not (det and not det['parked'])}
        reply, message = await self._command(run['robot_id'], 'navplan', args)
        if self._over(run):
            # Cancelled while sending: a route the robot took anyway must not drive
            if reply is None or plan_ok(reply):
                await self._command(run['robot_id'], 'cancel', {})
            return False
        if reply is None:
            status = (self._robot(run['robot_id']) or {}).get('status') or {}
            if status.get('current_navplan_id') != navplan_id:
                run['lost'] = True
                self._end(run, 'errored', message)
                return False
        elif not reply.get('success'):
            self._end(run, refused_state, f'{refused}: {message}')
            return False
        run['state'] = 'executing'
        self._event(run, message or 'Route accepted')
        self._save(run)
        return True

    # -- tracking ----------------------------------------------------------------------

    def _status(self, robot_id, status):
        run = self._active.get(robot_id)
        if run is None or not isinstance(status, dict):
            return
        changed = False
        paused = bool(status.get('is_paused'))
        if paused != run['seen_paused']:
            run['seen_paused'] = paused
            self._event(run, 'Robot paused' if paused else 'Robot unpaused')
            changed = True
        if run['state'] != 'executing':
            if changed:
                self._save(run)
            return
        if status.get('current_navplan_id') != run['navplan_id']:
            # Once seen, another id means the robot dropped it (stack restart, replaced):
            # no cancel could end the run then
            if run['seen_navplan']:
                self._end(run, 'errored', DROPPED.format(id=run['navplan_id']))
            elif changed:
                self._save(run)
            return
        if not run['seen_navplan']:
            run['seen_navplan'] = True
            changed = True
        idx, count = status.get('navplan_waypoint_index'), status.get('navplan_waypoint_count')
        if isinstance(idx, int) and idx != run['waypoint_index']:
            run['waypoint_index'] = idx
            if isinstance(count, int):
                run['waypoint_count'] = count
            if idx >= 0:
                self._event(run, f'Waypoint {idx + 1} of {run["waypoint_count"]}')
            ws = run.get('wp_stops') or []
            if 1 <= idx <= len(ws):
                run['stop_index'] = max(run['stop_index'], ws[idx - 1] + 1)
            changed = True
        if run['mode'] == 'to' and run.get('footprint') and self._index is not None:
            pose = robot_pose(status)
            if pose:
                fi = traffic.foot_progress(self._index, run['footprint'], pose, run['foot_index'])
                if fi != run['foot_index']:
                    run['foot_index'] = fi
                    changed = True
        nav = status.get('navigation_state')
        if nav == 'navigating':
            run['switch_from'] = None
            run['switch_told'] = False
            pose = robot_pose(status)
            if pose:
                run['nav_pose'] = pose
        elif nav == 'map_switching':
            if not run['switch_told']:
                run['switch_told'] = True
                self._event(run, self._switch_text(run))
                changed = True
            run['saw_switch'] = True
            if run['switch_from'] is None:
                # Where the robot really stopped on the old map, carried across on recovery
                run['switch_from'] = run['nav_pose']
        final = status.get('current_navplan_status')
        if final in FINAL:
            if final == 'completed':
                self._part_done(run)
            elif final == 'errored' and run['saw_switch']:
                self._begin_recovery(run)
            else:
                self._end(run, final, f'Route {run["navplan_id"]}: {final}')
            return
        if changed:
            self._save(run)

    def _switch_text(self, run):
        """The pose the robot was told to start at on the next map."""
        at = run['waypoint_index']
        wp = next((w for w in reversed(run['waypoints'][:max(at, 0) + 1])
                   if w['type'] == 'map_switch'), None)
        if wp is None:
            return 'Switching map'
        pose = wp['new_map_pose']
        return 'Switching to ' + self._place(wp['new_map_id'], pose['position'],
                                             yaw_of(pose['orientation']))

    def _place(self, map_id, at, yaw):
        deg = round(math.degrees(math.atan2(math.sin(yaw), math.cos(yaw))))
        return f'{self.graphs.map_label(map_id)} at ({at["x"]:.2f}, {at["y"]:.2f}), {deg}°'

    def _connection(self, robot_id, state):
        run = self._active.get(robot_id)
        if run is None:
            return
        if state == 'offline':
            self._event(run, 'Robot went offline')
        elif state == 'online':
            self._event(run, 'Robot back online')
        else:
            return
        self._save(run)

    def _arrived(self, run):
        name = run['target']['name']
        if not run['photo_pin_id']:
            self._end(run, 'completed', f'Arrived at {name}.')
            return
        run['state'] = 'photos'
        run['photo'] = {'state': 'taking', 'count': 0, 'message': ''}
        self._event(run, f'Arrived at {name}; taking photos')
        self._save(run)
        self._spawn(self._photos_step(run))

    async def _photos_step(self, run):
        result = await self._take_photos(run['robot_id'], run['graph_id'], run['photo_pin_id'])
        run['photo'] = result
        if self._over(run):
            self._save(run)
            return
        word = 'saved' if result['state'] == 'done' else 'failed'
        self._end(run, 'completed', f'Arrived at {run["target"]["name"]}; photos {word}.')

    # -- recovery ------------------------------------------------------------------

    def _begin_recovery(self, run):
        run['state'] = 'recovering'
        self._event(run, 'Map switch did not localize: recovering automatically')
        self._save(run)
        self._spawn(self._recover(run))

    def _estimate(self, run, view):
        """The robot's own pose when it is on a map of this route."""
        pose = robot_pose((view or {}).get('status')) if (view or {}).get('online') else None
        return pose if pose and pose['map'] in run['maps'] else None

    async def _reachable(self, run):
        """A mission's route waits for its robot to be back; False: the route is over."""
        while run['mission_id'] and not (self._robot(run['robot_id']) or {}).get('online'):
            await self._sleep(1.0)
            if self._over(run):
                return False
        return not self._over(run)

    async def _recover(self, run):
        robot_id = run['robot_id']
        crossings = run['crossings']
        frozen = run.get('switch_from')
        found = carry(frozen, crossings) if frozen else None
        if found:
            crossing, carried = found
        else:
            here = robot_pose((self._robot(robot_id) or {}).get('status'))
            crossing, carried = (crossing_into(crossings, here['map']) if here else None), None
        if crossing is None or not crossing['rest_stops']:
            self._end(run, 'errored', NO_REST)
            return

        try_no = 0
        while True:
            try_no += 1
            await self._sleep(RECOVER_FIRST_SEC if try_no == 1 else RECOVER_RETRY_SEC)
            if not await self._reachable(run):
                return
            view = self._robot(robot_id)
            reason = blocker(view, 'relocalize')
            if reason:
                self._end(run, 'errored', reason)
                return
            waited = 0.0
            while (view.get('status') or {}).get('localization_status') == 'pending' \
                    and waited < PENDING_WAIT_SEC:
                await self._sleep(PENDING_POLL_SEC)
                waited += PENDING_POLL_SEC
                if self._over(run):
                    return
                view = self._robot(robot_id) or view
            pose = try_pose(try_no, carried, self._estimate(run, view))
            if pose is None:
                self._end(run, 'errored', NO_POSITION)
                return
            source = 'where the robot stopped' if pose is carried else "the robot's own estimate"
            self._event(run, f'Relocalizing on {self._place(pose["map"], pose, pose["yaw"])}, '
                             f'{source}, try {try_no}/{RECOVER_TRIES}')
            self._save(run)
            reply, message = await self._command(
                robot_id, 'relocalize',
                {'map_id': pose['map'], 'x': pose['x'], 'y': pose['y'], 'yaw': pose['yaw']})
            if self._over(run):
                return
            if plan_ok(reply):
                break
            if reply is None and run['mission_id'] \
                    and not (self._robot(robot_id) or {}).get('online'):
                try_no -= 1        # lost to a dropout
                continue
            if try_no == RECOVER_TRIES:
                self._end(run, 'errored', f'Map switch recovery stopped '
                                          f'({RECOVER_TRIES}/{RECOVER_TRIES} tries): {message}')
                return
            self._event(run, f'Try {try_no} failed: {message}')

        await self._sleep(RECOVER_SETTLE_SEC)
        if not await self._reachable(run):
            return
        view = self._robot(robot_id)
        reason = blocker(view, 'navplan')
        if reason:
            self._end(run, 'errored', reason)
            return
        status = view.get('status') or {}
        if status.get('is_paused') or not_walking(status):
            self._end(run, 'errored', NOT_READY_AFTER)
            return
        rest = crossing['rest_stops']
        at = robot_pose(status)
        first, goal = rest[0], rest[-1]
        if not at or at['map'] != first['map']:
            label = self.graphs.map_label
            on = label(at['map']) if at else 'no map'
            self._end(run, 'errored', f'The robot is on {on}, but the rest of the route is on '
                                      f'{label(first["map"])}. Relocalize it on '
                                      f'{label(first["map"])}.')
            return
        if goal['map'] == at['map'] and \
                math.hypot(goal['x'] - at['x'], goal['y'] - at['y']) < ARRIVED_M:
            self._event(run, f'Localized again; the robot is already at {goal["name"]}')
            self._arrived(run)
            return
        run['crossings'] = crossings[crossings.index(crossing) + 1:]
        left = len(rest)
        # Traffic sends the rest, as the next part of the same run
        run.update(stop_index=len(run['stops']) - left, part_to=None, wp_stops=[],
                   state='waiting', wait=None)
        self._event(run, f'Localized again; continuing the same route to {goal["name"]} '
                         f'({left} stop{"" if left == 1 else "s"} left)')
        self._save(run)
        self._tick_safely()

    # -- traffic -----------------------------------------------------------------------

    def _part_done(self, run):
        """The robot finished the sent part: wait for the next one, park, or arrive."""
        last = len(run['stops']) - 1
        end = run['part_to'] if run['part_to'] is not None else last
        run['stop_index'] = max(run['stop_index'], end + 1)
        detour = run.get('detour')
        if end < last:
            run.update(state='waiting', part_to=None)
        elif detour and not detour['parked']:
            detour['parked'] = True
            run.update(state='waiting', part_to=None)
            self._event(run, f'At {run["stops"][-1]["name"]}: giving way to '
                             f'{", ".join(detour["yielded_to"])}')
        else:
            self._arrived(run)
            return
        self._save(run)
        self._tick_safely()

    def _tick_safely(self):
        try:
            self.traffic_tick()
        except Exception:  # noqa: BLE001  the 2 Hz loop retries
            log.exception('traffic tick failed')

    @staticmethod
    def _ready(v):
        """C2 may send this robot (registry view) a navplan now."""
        st = v.get('status') or {}
        return bool(v.get('online')) and blocker(v, 'navplan') is None \
            and st.get('localization_status') == 'localized' and not st.get('is_paused') \
            and not_walking(st) is None

    def _busy_why(self, v):
        """Why traffic may not move this robot when it has no run, or None."""
        st = v.get('status') or {}
        nav = st.get('navigation_state')
        if not v.get('online'):
            return 'offline'
        if st.get('is_paused'):
            return 'paused'
        if nav == 'station':
            return 'at station'
        if nav == 'charging':
            return 'charging'
        if nav in ('navigating', 'map_switching') and v['robot_id'] not in self._active:
            return 'driving on its own'
        if self.mission_of(v['robot_id']):
            return 'on a mission'
        return None if self._ready(v) else 'not ready'

    def _robot_snaps(self):
        out = []
        for v in self._registry.snapshot(time.time()):
            st = v.get('status') or {}
            pose = robot_pose(st)
            why = self._busy_why(v)
            out.append({'robot_id': v['robot_id'], 'map': pose['map'] if pose else None,
                        'x': pose['x'] if pose else None, 'y': pose['y'] if pose else None,
                        'online': bool(v.get('online')), 'free': why is None, 'why': why})
        return out

    @staticmethod
    def _run_snap(run):
        return {'robot_id': run['robot_id'], 'priority': run['priority'],
                'created_at': run['created_at'], 'mode': run['mode'], 'stops': run['stops'],
                'stop_index': run['stop_index'], 'part_to': run['part_to'],
                'driving': run['state'] != 'waiting' or bool(run.get('busy')),
                'footprint': run.get('footprint'), 'foot_index': run.get('foot_index') or 0,
                'detour': run.get('detour')}

    def traffic_tick(self, await_robot=None):
        """Decide every run's next step and act on it (on the loop). Sends run as tasks, except
        `await_robot`'s, which comes back as a coroutine for the caller to await."""
        now = self._clock()
        if now < self._ready_at:
            return None
        graph = self.graphs.active_graph()
        if not graph:
            return None
        index = traffic.GraphIndex(graph)
        self._index = index
        for run in list(self._active.values()):
            if run['state'] == 'waiting' and not run.get('busy') \
                    and any(s['id'] not in index.pins for s in run['stops']):
                self._end(run, 'errored', ROUTE_CHANGED)
        robots = self._robot_snaps()
        online = {r['robot_id'] for r in robots if r['online']}
        out = traffic.decide(index, robots, [self._run_snap(r) for r in self._active.values()])
        self._held = out['held']
        mine = None
        for rid, d in out['runs'].items():
            run = self._active.get(rid)
            if run is None or run['state'] != 'waiting' or run.get('busy') or rid not in online:
                continue
            coro = self._apply(run, d, index, now)
            if coro is None:
                if d['kind'] == 'wait' and self._needs_hold(run, now):
                    # Marked before the task runs, so no second hold is queued meanwhile
                    run['busy'] = True
                    run['held_at'] = now
                    self._spawn(self._hold(run))
                continue
            if rid == await_robot:
                mine = coro
            else:
                self._spawn(coro)
        for move in out['idle_moves']:
            rid = move['robot_id']
            if rid in self._active or rid in self._moving:
                continue
            self._moving.add(rid)
            self._spawn(self._start_traffic_run(rid, move['pin_id'], move['for']))
        self._note_standoffs(out['standoffs'])
        self._clear_waits(now)
        return mine

    def _apply(self, run, d, index, now):
        kind = d['kind']
        if kind == 'wait':
            w = {'text': d['text'], 'key': d.get('key'), 'holder': d.get('holder')}
            if run['wait'] != w:
                run['wait'] = w
                if run['waited_at'] is None:
                    run['waited_at'] = now
                self._event(run, d['text'])
                self._save(run)
            elif not run['warned'] and now - (run['waited_at'] or now) > WAIT_WARN_SEC:
                run['warned'] = True
                self._warn(run, f'{d["text"]} for over {int(WAIT_WARN_SEC)} s')
                self._save(run)
            return None
        if kind in ('send', 'send_all'):
            i, last = run['stop_index'], len(run['stops']) - 1
            j = d['to_stop'] if kind == 'send' else last
            if i > last:
                self._arrived(run)
                return None
            wps, wp_stops = traffic.part_waypoints(run['stops'], i, max(i, j))
            run.update(part_from=i, part_to=max(i, j), wp_stops=wp_stops, wait=None,
                       waited_at=None, warned=False, state='sending')
            end_action = traffic.end_action_for(run, max(i, j) == last)
            first = not run['navplan_ids']
            if first:
                self._event(run, f'Sending the route to {run["target"]["name"]}')
                return self._send(run, wps, end_action, 'The robot refused the route',
                                  'rejected')
            return self._send(run, wps, end_action,
                              'The robot refused the next part of the route', 'errored')
        if kind == 'detour':
            f = max(run['stop_index'] - 1, 0)
            self._reroute(run, run['stops'][:f] + d['stops'])
            run['wait'] = None
            self._event(run, f'Taking another way to {run["target"]["name"]}')
            self._save(run)
            return None
        if kind == 'yield':
            prefix = run['stops'][:max(run['stop_index'] - 1, 0)] if run['mode'] != 'to' else []
            run['detour'] = {'pin_id': d['pin_id'], 'yielded_to': d['yielded_to'],
                             'parked': False, 'target_id': run['target']['pin_id'],
                             'mode': run['mode']}
            if run['mode'] == 'to':
                run['stop_index'] = 0
            run.update(mode='through', footprint=None, foot_index=0, wait=None)
            self._reroute(run, prefix + d['stops'])
            self._event(run, f'Giving way to {", ".join(d["yielded_to"])}: going to '
                             f'{index.pins[d["pin_id"]]["name"]}')
            self._save(run)
            return None
        if kind == 'resume':
            run['busy'] = True
            return self._resume(run)
        return None

    # -- hold and clear plans: what the robot shows while C2 holds it ----------------

    def _needs_hold(self, run, now):
        """A waiting run whose robot sits idle: tell it to wait, so it shows WAITING."""
        if run['state'] != 'waiting' or run.get('busy'):
            return False
        if run.get('held_at') is not None and now - run['held_at'] < HOLD_RETRY_SEC:
            return False
        view = self._robot(run['robot_id'])
        if view is None or not self._ready(view):
            return False
        st = view.get('status') or {}
        return st.get('navigation_state') in HOLD_FROM and robot_pose(st) is not None

    async def _hold(self, run):
        """Send the hold plan (traffic_tick has marked the run busy)."""
        try:
            pose = robot_pose((self._robot(run['robot_id']) or {}).get('status'))
            if pose is None:
                return
            navplan_id = self._next_navplan_id()
            run.setdefault('hold_ids', []).append(navplan_id)
            self._save(run)
            reply, message = await self._command(
                run['robot_id'], 'navplan',
                {'navplan_id': navplan_id, 'waypoints': [here_waypoint(pose)],
                 'end_action': 'wait'})
            if self._over(run):
                # Ended while the hold was on its way: clear it like any other wait
                if plan_ok(reply):
                    self._note_unwait(run)
                return
            if plan_ok(reply):
                self._event(run, 'Told to wait here')
                self._save(run)
            elif not run.get('hold_warned'):
                run['hold_warned'] = True
                self._warn(run, f'Could not tell the robot to wait: {message}')
                self._save(run)
        finally:
            run['busy'] = False

    def _note_unwait(self, run):
        ids = set(run.get('navplan_ids') or []) | set(run.get('hold_ids') or [])
        if ids:
            entry = self._unwait.setdefault(run['robot_id'], {'ids': set(), 'at': None})
            entry['ids'] |= ids

    def _clear_waits(self, now):
        """Robots left in C2's WAITING with no run: back to IDLE with a same-spot plan."""
        for rid, entry in list(self._unwait.items()):
            if self.mission_of(rid):   # waiting between two skills
                continue
            if rid in self._active or rid in self._moving:
                del self._unwait[rid]
                continue
            view = self._robot(rid)
            st = (view or {}).get('status') or {}
            if st.get('current_navplan_id') not in entry['ids']:
                del self._unwait[rid]
                continue
            if st.get('navigation_state') != 'waiting' or not self._ready(view):
                continue
            if entry['at'] is not None and now - entry['at'] < HOLD_RETRY_SEC:
                continue
            pose = robot_pose(st)
            if pose is None:
                continue
            entry['at'] = now
            self._spawn(self._clear(rid, entry, pose))

    async def _clear(self, robot_id, entry, pose):
        navplan_id = self._next_navplan_id()
        entry['ids'].add(navplan_id)
        reply, message = await self._command(
            robot_id, 'navplan', {'navplan_id': navplan_id, 'waypoints': [here_waypoint(pose)],
                                  'end_action': 'idle'})
        if plan_ok(reply):
            if self._unwait.get(robot_id) is entry:
                del self._unwait[robot_id]
        else:
            log.warning('could not clear WAITING on %s: %s', robot_id, message)

    def _reroute(self, run, stops):
        stops = [{k: s.get(k) for k in STOP_KEYS} for s in stops]
        run['stops'] = stops
        run['legs'] = [[a['id'], b['id']] for a, b in zip(stops, stops[1:])
                       if a['map'] == b['map']]
        run['crossings'] = crossings_of(stops)

    async def _resume(self, run):
        """Parked at Staging and clear: replan from here to the original target."""
        try:
            det = run['detour']
            view = self._robot(run['robot_id'])
            try:
                graph, pv = await asyncio.to_thread(self._preview, view, det['target_id'])
            except RunRefused as exc:
                self._end(run, 'errored', str(exc))
                return
            plan = pv[det['mode']]
            if self._over(run):
                return
            if not plan['ok']:
                self._end(run, 'errored', plan['reason'])
                return
            fp = None
            if det['mode'] == 'to':
                fp = await asyncio.to_thread(self._footprint, graph, view.get('status'),
                                             plan['stops'])
            if self._over(run):
                return
            run.update(mode=det['mode'], detour=None, footprint=fp, foot_index=0, stop_index=0,
                       part_to=None, wp_stops=[])
            self._reroute(run, plan['stops'])
            self._event(run, f'Continuing to {run["target"]["name"]}')
            self._save(run)
        finally:
            run['busy'] = False

    async def _start_traffic_run(self, robot_id, pin_id, for_robot):
        """Move an idle robot that is in the way to a Staging pin, as a run of its own."""
        try:
            view = self._robot(robot_id)
            if robot_id in self._active or blocker(view, 'navplan'):
                return
            try:
                graph, pv = await asyncio.to_thread(self._preview, view, pin_id)
            except RunRefused as exc:
                log.warning('no Staging move for %s: %s', robot_id, exc)
                return
            plan = pv['through']
            if not plan['ok'] or robot_id in self._active:
                log.warning('no Staging move for %s: %s', robot_id, plan.get('reason'))
                return
            name = plan['stops'][-1]['name']
            run = self._new_run(robot_id, graph, pin_id, name, 'through', plan, None, 0,
                                'traffic', None)
            self._active[robot_id] = run
            self._event(run, f'Moved by C2 to {name}: making way for {for_robot}')
            self._save(run)
            mine = self.traffic_tick(await_robot=robot_id)
            if mine is not None:
                await mine
        finally:
            self._moving.discard(robot_id)

    def _note_standoffs(self, cycles):
        now = {frozenset(c) for c in cycles}
        for c in now - self._standoffs:
            names = ' and '.join(sorted(c))
            for rid in sorted(c):
                run = self._active.get(rid)
                if run is not None:
                    self._warn(run, f'Standoff: {names} wait for each other and no Staging pin '
                                    'is free. Move one of them by hand.')
                    break
        self._standoffs = now

    def _warn(self, run, message):
        if self.event_log is None:
            return
        self.event_log.add(run['robot_id'], 'warning', 'route', message, source='c2',
                           run_id=run['run_id'], data={'target': run['target']['name'],
                                                       'state': run['state']},
                           at=self._clock())

    def traffic_view(self):
        """Who holds what, from the last tick: {held: [{key, robot_id, pins}]}."""
        index = self._index
        held = []
        for key, rid in sorted(self._held.items()):
            pins = index.pins_of(key) if index else []
            held.append({'key': key, 'robot_id': rid, 'pins': pins})
        return {'held': held}

    # -- cancel and photos -------------------------------------------------------------

    def is_active(self, robot_id):
        return robot_id in self._active

    def returning(self, robot_id):
        """On its way back to a charger by itself: anyone may take it."""
        run = self._active.get(robot_id)
        return run is not None and run['origin'] == RETURN

    def settling(self, robot_id):
        """Being told that its last wait is over."""
        entry = self._unwait.get(robot_id)
        return entry is not None and entry['at'] is not None \
            and self._clock() - entry['at'] < CLEAR_SETTLE_SEC

    async def stop_return(self, robot_id, why):
        """Stop a robot on its way back; RunRefused when it does not stop."""
        if self.returning(robot_id):
            await self._clear_route(robot_id, why)

    async def _clear_route(self, robot_id, why):
        """Cancel the robot's route (C2's or its own), then wait until it takes a new one."""
        nav = lambda: ((self._robot(robot_id) or {}).get('status') or {}).get('navigation_state')
        if robot_id not in self._active and nav() not in BUSY_NAV:
            return
        result = await self.cancel(robot_id, why)
        if not result['success'] and robot_id in self._active:
            raise RunRefused(f"The current route was not cancelled: {result['message']}")
        for _ in range(int(REPLACE_SETTLE_SEC / PENDING_POLL_SEC)):
            if nav() not in BUSY_NAV:
                return
            await self._sleep(PENDING_POLL_SEC)
        raise RunRefused(NOT_STOPPED)

    async def cancel(self, robot_id, why='Cancelled by the operator.'):
        """Stop the robot and end its run. {success, message}.

        A run C2 itself is driving (sending, recovering, photos) ends cancelled whatever the
        robot answers; an executing one when the robot confirms or its status shows it.
        Without a run to end: RunRefused when C2 may not send, CommandTimeout / GatewayDown.
        """
        view = self._robot(robot_id)
        reason = blocker(view, 'cancel')
        reply, error = None, None
        if not reason:
            try:
                reply = await self._gw.request(robot_id, 'cancel', {}, TIMEOUTS['cancel'])
            except (CommandTimeout, GatewayDown) as exc:
                error = exc
        message = str(reply.get('message', '')) if reply is not None else str(reason or error)
        run = self._active.get(robot_id)
        if run is not None:
            if run['state'] != 'executing' or plan_ok(reply):
                self._end(run, 'cancelled', why)
                return {'success': True, 'message': 'Route cancelled.'}
            self._event(run, f'Cancel asked; the robot answered: {message}')
            self._save(run)
        if reason:
            raise RunRefused(reason)
        if error:
            raise error
        return {'success': plan_ok(reply), 'message': message}

    def settle(self, run_id, message):
        """The robot said it got there: nothing is left to do for this run."""
        run = next((r for r in self._active.values() if r['run_id'] == run_id), None)
        if run is not None:
            self._end(run, 'completed', message)

    async def start_photos(self, robot_id, graph_id, pin_id):
        """Photos at a pin by hand. {state: done|failed, count, message}."""
        if robot_id in self._active:
            raise RunRefused('The robot has a route running.')
        self._refuse_on_mission(robot_id)
        return await self._take_photos(robot_id, graph_id, pin_id)

    async def _take_photos(self, robot_id, graph_id, pin_id):
        view = self._robot(robot_id)
        reason = blocker(view, 'photos')
        if reason:
            return {'state': 'failed', 'count': 0, 'message': reason}
        token = self.tokens.issue(robot_id, view['ip'], graph_id, pin_id, time.time())
        reply, message = await self._command(robot_id, 'photos',
                                             {'upload_path': f'/api/fleet/photos/{token}'})
        if plan_ok(reply):
            return {'state': 'done', 'count': int(reply.get('count') or 0), 'message': message}
        return {'state': 'failed', 'count': 0, 'message': message}

    # -- views -----------------------------------------------------------------------

    def view(self, run):
        v = {k: copy.deepcopy(run.get(k)) for k in VIEW_KEYS}
        v['events'] = copy.deepcopy(run['events'][-EVENTS_KEPT:])
        return v

    def view_for(self, robot_id, now):
        """The robot's active run, else its last one if it ended under a minute ago, else None."""
        run = self._active.get(robot_id)
        if run is not None:
            return self.view(run)
        last = self._last.get(robot_id)
        if last is not None and last['ended_at'] is not None \
                and now - last['ended_at'] < LAST_RUN_SEC:
            return self.view(last)
        return None

    def get_run(self, run_id):
        for run in (*self._active.values(), *self._last.values()):
            if run['run_id'] == run_id:
                return self.view(run)
        if self._col is None:
            return None
        doc = self._col.find_one({'_id': run_id})
        return self.view(self._from_doc(doc)) if doc else None

    def list_runs(self, robot_id=None, limit=20):
        """Newest first."""
        if self._col is None:
            runs = [r for r in (*self._active.values(), *self._last.values())
                    if robot_id is None or r['robot_id'] == robot_id]
            runs.sort(key=lambda r: r['created_at'], reverse=True)
            return [self.view(r) for r in runs[:limit]]
        query = {'robot_id': robot_id} if robot_id else {}
        live = {r['run_id']: r for r in self._active.values()}
        out = []
        for doc in self._col.find(query).sort('created_at', -1).limit(limit):
            out.append(self.view(live.get(doc['_id']) or self._from_doc(doc)))
        return out

    # -- helpers ---------------------------------------------------------------------

    def _robot(self, robot_id):
        return self._registry.get(robot_id, time.time())

    async def _command(self, robot_id, kind, args):
        """(reply or None, message): transport failures come back as a None reply."""
        try:
            reply = await self._gw.request(robot_id, kind, args, TIMEOUTS[kind])
        except (CommandTimeout, GatewayDown) as exc:
            return None, str(exc)
        return reply, str(reply.get('message', ''))

    @staticmethod
    def _over(run):
        return run['state'] in FINAL

    def _event(self, run, message):
        run['message'] = message
        at = self._clock()
        run['events'] = (run['events'] + [{'at': at, 'state': run['state'],
                                           'message': message}])[-EVENTS_KEPT:]
        if self.event_log is not None:
            target = run['target']['name']
            self.event_log.add(run['robot_id'], RUN_SEVERITY.get(run['state'], 'info'), 'route',
                               message if target in message else f'To {target}: {message}',
                               source='c2', run_id=run['run_id'],
                               data={'target': target, 'state': run['state']}, at=at,
                               mission_id=run.get('mission_id'))

    def _end(self, run, state, message):
        if self._over(run):
            return
        run['state'] = state
        run['ended_at'] = self._clock()
        self._event(run, message)
        if self._active.get(run['robot_id']) is run:
            del self._active[run['robot_id']]
        self._last[run['robot_id']] = run
        self._note_unwait(run)
        self._save(run)

    def _save(self, run):
        if self._col is None:
            return
        try:
            self._col.replace_one({'_id': run['run_id']}, {**run, '_id': run['run_id']},
                                  upsert=True)
        except Exception as exc:  # noqa: BLE001  the run goes on; Mongo catches up next change
            log.warning('run %s not saved: %s', run['run_id'], exc)

    @staticmethod
    def _from_doc(doc):
        run = {k: v for k, v in doc.items() if k != '_id'}
        run.setdefault('events', [])
        run.setdefault('navplan_ids', [])
        run.setdefault('crossings', [])
        run.setdefault('seen_paused', False)
        run.setdefault('switch_told', False)
        run.setdefault('waypoints', [])
        run.setdefault('seen_navplan', False)
        run.setdefault('hold_ids', [])
        run.setdefault('hold_warned', False)
        for k in ('saw_switch', 'switch_from', 'nav_pose', 'photo', 'photo_pin_id', 'ended_at',
                  'part_to', 'wait', 'waited_at', 'detour', 'footprint', 'held_at', 'mission_id',
                  'visit'):
            run.setdefault(k, None)
        for k, v in (('priority', 50), ('origin', 'operator'), ('stop_index', 0),
                     ('part_from', 0), ('wp_stops', []), ('warned', False), ('foot_index', 0),
                     ('lost', False)):
            run.setdefault(k, v)
        run['busy'] = False
        return run
