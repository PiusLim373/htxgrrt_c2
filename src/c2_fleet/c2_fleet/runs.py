"""Route runs: C2 sends a planned route, follows it through the robot's status, recovers a map
switch that did not converge, takes POI photos on arrival, and keeps every run in Mongo `runs`.

Runs change only on the event loop; status from the MQTT thread hops onto it. A run is
sending -> executing [-> recovering -> executing ...] [-> photos] -> completed, or ends
cancelled / errored / rejected.
"""

import asyncio
import copy
import logging
import math
import time
import uuid

from c2_fleet.commands import TIMEOUTS, CommandTimeout, GatewayDown, blocker
from c2_fleet.photos import PhotoTokens
from c2_fleet.planner import crossings_of, preview
from c2_fleet.recovery import carry, crossing_into, try_pose

log = logging.getLogger('c2_fleet.runs')

ACTIVE = ('sending', 'executing', 'recovering', 'photos')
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
LAST_RUN_SEC = 60.0
EVENTS_KEPT = 20
ARRIVED_M = 0.5

ROUTE_CHANGED = 'The route changed since you reviewed it: review it again'
DROPPED = 'The robot is no longer running this route (navplan {id}).'
RESTARTED = 'c2_fleet restarted'
ALREADY_RUNNING = 'The robot already has a route running: cancel it first.'
NOT_LOCALIZED = 'The robot is not localized. Relocalize it first.'
PAUSED = 'The robot is paused: unpause it first.'
NO_CAMERAS = 'This robot has no cameras.'
NO_POSITION = 'The robot has no position on a map of this route.'
NO_REST = 'Map switch did not localize, and C2 could not tell which switch the robot was ' \
          'crossing. Relocalize it and send the route again.'
NOT_READY_AFTER = ('Localized again, but the robot is paused or not in walking mode: send the '
                   'route again.')

RUN_SEVERITY = {'errored': 'error', 'rejected': 'error', 'recovering': 'warning'}

VIEW_KEYS = ('run_id', 'robot_id', 'graph_id', 'target', 'mode', 'stops', 'legs', 'state',
             'navplan_id', 'waypoint_index', 'waypoint_count', 'message', 'photo',
             'created_at', 'ended_at')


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


class RunExecutor:

    def __init__(self, registry, gateway, graphs, collection=None, tokens=None,
                 sleep=asyncio.sleep, clock=time.time, event_log=None):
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

    # -- lifecycle -------------------------------------------------------------

    async def load(self):
        """Bind to the running loop; pick up runs a previous c2_fleet left going."""
        self._loop = asyncio.get_running_loop()
        if self._col is None:
            return
        for doc in self._col.find({'state': {'$in': list(ACTIVE)}}):
            run = self._from_doc(doc)
            if run['state'] == 'executing' and run['robot_id'] not in self._active:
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

    async def start(self, robot_id, target_pin_id, mode, photos, expect_stops):
        """Replan, check, send. The run view (it may already have ended rejected)."""
        if mode not in ('to', 'through'):
            raise RunRefused(f'unknown route mode {mode}')
        view = self._robot(robot_id)
        reason = blocker(view, 'navplan')
        if reason:
            raise RunRefused(reason)
        if robot_id in self._active:
            raise RunRefused(ALREADY_RUNNING)
        status = view.get('status') or {}
        if status.get('localization_status') != 'localized':
            raise RunRefused(NOT_LOCALIZED)
        reason = not_walking(status)
        if reason:
            raise RunRefused(reason)
        if status.get('is_paused'):
            raise RunRefused(PAUSED)
        if photos and not view.get('cameras'):
            raise RunRefused(NO_CAMERAS)

        graph, pv = await asyncio.to_thread(self._preview, view, target_pin_id)
        plan = pv[mode]
        if not plan['ok']:
            raise RunRefused(plan['reason'])
        if [s['id'] for s in plan['stops']] != list(expect_stops):
            raise RunRefused(ROUTE_CHANGED)
        target = next(p for p in graph['pins'] if p['id'] == target_pin_id)
        name = plan['stops'][-1]['name']
        if photos and (target.get('type') != 'action' or target.get('source') == 'mapping'):
            raise RunRefused(f'{name} is not a route Point of Interest: photos are taken only '
                             'at those.')
        if robot_id in self._active:   # another start won while this one planned
            raise RunRefused(ALREADY_RUNNING)

        run = {
            'run_id': uuid.uuid4().hex, 'robot_id': robot_id, 'graph_id': graph['graph_id'],
            'maps': list(graph['maps']), 'target': {'pin_id': target_pin_id, 'name': name},
            'mode': mode, 'stops': plan['stops'], 'legs': plan['legs'],
            'waypoints': plan['waypoints'],
            'crossings': crossings_of(plan['stops']),
            'state': 'sending', 'navplan_id': None, 'navplan_ids': [], 'waypoint_index': -1,
            'waypoint_count': len(plan['waypoints']), 'message': '',
            'photo_pin_id': target_pin_id if photos else None, 'photo': None, 'events': [],
            'created_at': self._clock(), 'ended_at': None, 'saw_switch': False,
            'switch_told': False, 'switch_from': None, 'nav_pose': None, 'seen_paused': False,
            'seen_navplan': False,
        }
        self._active[robot_id] = run
        self._event(run, f'Sending the route to {name}')
        await self._send(run, plan['waypoints'], 'The robot refused the route', 'rejected')
        return self.view(run)

    def _next_navplan_id(self):
        # Epoch ms, as the robot expects; never repeats within this process
        self._last_navplan_id = max(int(self._clock() * 1000), self._last_navplan_id + 1)
        return self._last_navplan_id

    async def _send(self, run, waypoints, refused, refused_state):
        """Send waypoints as a new navplan of `run`; True when the robot took it."""
        navplan_id = self._next_navplan_id()
        run['navplan_ids'].append(navplan_id)
        run.update(navplan_id=navplan_id, waypoints=waypoints, waypoint_index=-1,
                   waypoint_count=len(waypoints), saw_switch=False, switch_told=False,
                   switch_from=None, nav_pose=None, seen_navplan=False)
        self._save(run)
        reply, message = await self._command(run['robot_id'], 'navplan',
                                             {'navplan_id': navplan_id, 'waypoints': waypoints})
        if self._over(run):
            # Cancelled while sending: a route the robot took anyway must not drive
            if reply is None or plan_ok(reply):
                await self._command(run['robot_id'], 'cancel', {})
            return False
        if reply is None:
            status = (self._robot(run['robot_id']) or {}).get('status') or {}
            if status.get('current_navplan_id') != navplan_id:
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
                self._arrived(run)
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

        for try_no in range(1, RECOVER_TRIES + 1):
            await self._sleep(RECOVER_FIRST_SEC if try_no == 1 else RECOVER_RETRY_SEC)
            if self._over(run):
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
            if try_no == RECOVER_TRIES:
                self._end(run, 'errored', f'Map switch recovery stopped '
                                          f'({RECOVER_TRIES}/{RECOVER_TRIES} tries): {message}')
                return
            self._event(run, f'Try {try_no} failed: {message}')

        await self._sleep(RECOVER_SETTLE_SEC)
        if self._over(run):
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
        if await self._send(run, crossing['rest_waypoints'],
                            'Localized again, but the robot refused the route', 'errored'):
            self._event(run, f'Localized again; continuing the same route to {goal["name"]} '
                             f'({left} stop{"" if left == 1 else "s"} left)')
            self._save(run)

    # -- cancel and photos -------------------------------------------------------------

    async def cancel(self, robot_id):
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
                self._end(run, 'cancelled', 'Cancelled by the operator.')
                return {'success': True, 'message': 'Route cancelled.'}
            self._event(run, f'Cancel asked; the robot answered: {message}')
            self._save(run)
        if reason:
            raise RunRefused(reason)
        if error:
            raise error
        return {'success': plan_ok(reply), 'message': message}

    async def start_photos(self, robot_id, graph_id, pin_id):
        """Photos at a pin by hand. {state: done|failed, count, message}."""
        if robot_id in self._active:
            raise RunRefused('The robot has a route running.')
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
                               data={'target': target, 'state': run['state']}, at=at)

    def _end(self, run, state, message):
        if self._over(run):
            return
        run['state'] = state
        run['ended_at'] = self._clock()
        self._event(run, message)
        if self._active.get(run['robot_id']) is run:
            del self._active[run['robot_id']]
        self._last[run['robot_id']] = run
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
        for k in ('saw_switch', 'switch_from', 'nav_pose', 'photo', 'photo_pin_id', 'ended_at'):
            run.setdefault(k, None)
        return run
