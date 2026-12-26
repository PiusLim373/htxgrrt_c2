"""Missions: a workflow running on a robot. The robot runs the flow itself (mission_core); C2
queues missions, picks the robot, hands the mission over, sends the routes it asks for through
RunExecutor, and follows its reports.

queued -> running <-> paused -> completed / failed / cancelled. Everything here changes on the
event loop. Message formats: docs/superpowers/specs/2026-12-25-mission-executor-design.md
"""

import asyncio
import copy
import logging
import math
import re
import shutil
import time
import uuid
from pathlib import Path

from c2_fleet import flow
from c2_fleet.commands import TIMEOUTS, CommandTimeout, GatewayDown, blocker
from c2_fleet.pins import display_name
from c2_fleet.planner import AT_PIN_M
from c2_fleet.returns import AutoReturn
from c2_fleet.runs import FINAL as RUN_FINAL
from c2_fleet.runs import RESTARTED, RunRefused, not_walking, plan_ok, robot_pose

log = logging.getLogger('c2_fleet.missions')

LIVE = ('queued', 'running', 'paused')
FINAL = ('completed', 'failed', 'cancelled')
MIN_BATTERY = 30
OFFLINE_TELL_SEC = 30.0
POLL_SEC = 0.2
DISPATCH_RETRY_SEC = 2.0
ARRIVED_GRACE_SEC = 3.0    # the robot normally says so itself
LOST_SETTLE_SEC = 3.0      # before a resend: by then the status shows if the robot took the lost one
LOST_TRIES = 3
REFUSED_SEC = (5.0, 60.0)   # a robot that refused a mission is not asked again before
UNKNOWN_EVERY_SEC = 5.0
SKEW_SEC = 2.0
REPORT_POLLS = 15
EVENTS_KEPT = 500
RECENT_KEPT = 50
RECENT_SEC = 120.0
PRUNE_EVERY_SEC = 3600.0
ID_RE = re.compile(r'^m_[a-f0-9]{32}$')
FROM_DASHBOARD = 'Paused: the route was cancelled from the Dashboard'
HERE = object()             # an event of the current skill
OLD_VERSION = 'C2 was updated while this mission was going: start it again'

SUMMARY_KEYS = ('mission_id', 'no', 'name', 'workflow_id', 'graph_id', 'priority', 'want_robot',
                'robot_type', 'robot_id', 'state', 'need', 'queue_why', 'message', 'waiting',
                'until', 'at', 'done', 'total', 'schedule_id', 'notice', 'created_at',
                'started_at', 'ended_at', 'rev', 'sent', 'wish', 'owed', 'offline_since')
FULL_KEYS = SUMMARY_KEYS + ('blocks', 'steps', 'laps', 'va', 'sound', 'shots', 'anomalies',
                            'events', 'leg', 'held', 'uploaded')
# What only C2 keeps about a mission
C2_FIELDS = {'seq': 0, 'seen_n': 0, 'want': None, 'leg': None, 'wish': None, 'sent': False,
             'owed': False, 'offline_since': None, 'uploaded': [], 'skews': {}}
FROM_ROBOT = ('at', 'laps', 'steps', 'done', 'want', 'waiting', 'va', 'sound', 'alarm', 'held')


class MissionRefused(Exception):
    """C2 will not do this with the mission; the message says why."""


class _Runtime:
    """What a live mission needs in memory only."""

    def __init__(self):
        self.busy = False       # one _follow at a time
        self.again = False
        self.retry_at = 0.0
        self.lost = 0           # routes in a row that got no answer
        self.offline_told = False
        self.refused = {}       # robot_id -> (not before, wait, what it said)
        self.check = True       # ask whether the robot still has it (C2 or the robot was gone)


def label_of(m):
    return f'{m["name"]} #{m["no"]}'


def skill_now(m):
    """The current skill: {type, p, lap}. lap: [lap, times] of the repeat around it."""
    path = flow.path_to(m['blocks'], m['at'])
    if not path:
        return None
    lap = next(([m['laps'][b['id']], b['p']['times']] for b in reversed(path[:-1])
                if b['type'] == 'repeat' and b['id'] in m['laps']), None)
    return {'type': path[-1]['type'], 'p': copy.deepcopy(path[-1]['p']), 'lap': lap}


def step_name(block):
    """'Go to POI3', or the skill's name."""
    if block is None:
        return ''
    if block['type'] == 'goto':
        return f'Go to {block["p"].get("pin_name") or "waypoint"}'
    if block['type'] in ('va', 'sound'):
        what = 'Video analytics' if block['type'] == 'va' else 'Sound'
        return f'{what} {"on" if block["p"]["on"] else "off"}'
    return flow.SKILL_NAME[block['type']]


class MissionEngine:

    def __init__(self, registry, gateway, executor, workflow, collection=None, settings=None,
                 photos_dir=None, sleep=asyncio.sleep, clock=time.time, event_log=None):
        """workflow(id): the saved workflow (Mongo doc) or None."""
        self._registry = registry
        self._gw = gateway
        self._ex = executor
        self._workflow = workflow
        self._col = collection
        self._settings = settings
        self._photos_dir = photos_dir
        self._sleep = sleep
        self._clock = clock
        self.event_log = event_log
        self._loop = None
        self._live = {}      # mission_id -> mission
        self._recent = {}    # mission_id -> ended a moment ago
        self._owed = {}      # ended here, but the robot has not confirmed it
        self._rt = {}        # mission_id -> _Runtime
        self._tasks = set()
        self._last_no = 0
        self._ticking = False
        self._pruned_at = None
        self._unsaved = set()
        self._unknown = {}   # (robot_id, mission_id) -> when C2 last told it to stop
        self._freeing = set()   # robots C2 stops on their way back, for a mission
        executor.mission_of = self.mission_of
        self.returns = AutoReturn(executor, self._robot, self.mission_of, self._spawn, settings,
                                  clock, lambda: self.event_log, self._ending)

    # -- lifecycle -------------------------------------------------------------------

    async def load(self):
        """After RunExecutor.load(): pick up the missions a previous c2_fleet left going."""
        self._loop = asyncio.get_running_loop()
        self.returns.load()
        if self._col is None:
            return
        self._col.create_index([('ended_at', -1), ('_id', -1)])
        for doc in self._col.find({'$or': [{'state': {'$in': list(LIVE)}}, {'owed': True}]}):
            m = {k: v for k, v in doc.items() if k != '_id'}
            old = 'seq' not in m
            for k, v in C2_FIELDS.items():
                m.setdefault(k, copy.copy(v))
            self._rt[m['mission_id']] = _Runtime()
            if m['state'] in FINAL:
                self._owed[m['mission_id']] = m
                continue
            self._live[m['mission_id']] = m
            if old and m['state'] != 'queued':
                self._finish(m, 'failed', OLD_VERSION)

    async def idle(self):
        """Wait until no mission step is running (tests)."""
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)

    def _spawn(self, coro):
        task = self._loop.create_task(coro)
        self._tasks.add(task)

        def done(t):
            self._tasks.discard(t)
            if not t.cancelled() and t.exception():
                log.error('mission step failed', exc_info=t.exception())
        task.add_done_callback(done)

    async def tick(self):
        """Give queued missions a robot, and drop old ones. Twice a second."""
        if self._ticking:
            return
        self._ticking = True
        try:
            await self._dispatch()
            self.returns.tick()
            for m in [m for m in self._live.values() if m['state'] != 'queued']:
                self._kick(m)
            for m in list(self._owed.values()):
                self._kick(m)
            now = self._clock()
            for mid in [k for k, m in self._recent.items() if now - m['ended_at'] > RECENT_SEC]:
                del self._recent[mid]
            if self._pruned_at is None or now - self._pruned_at > PRUNE_EVERY_SEC:
                self._pruned_at = now
                await asyncio.to_thread(self._prune, now)
        finally:
            self._ticking = False

    def _prune(self, now):
        """Ended missions and their photos go when the log entries about them do."""
        if self._col is None or self.event_log is None:
            return
        old = {'ended_at': {'$ne': None, '$lt': now - self.event_log.retention_days() * 86400}}
        for doc in list(self._col.find(old, {'_id': 1})):
            if self._photos_dir and ID_RE.match(doc['_id']):
                shutil.rmtree(Path(self._photos_dir) / doc['_id'], ignore_errors=True)
            self._col.delete_one({'_id': doc['_id']})

    # -- creating ------------------------------------------------------------------------

    def _ready_blocks(self, workflow_id, pins):
        """(workflow, graph, blocks with this mission's waypoints); MissionRefused."""
        wf = self._workflow(workflow_id)
        if wf is None:
            raise MissionRefused('That workflow no longer exists.')
        graph = self._ex.graphs.active_graph()
        if not graph:
            raise MissionRefused('There is no active graph.')
        if wf['graph_id'] != graph['graph_id']:
            raise MissionRefused(f'{wf["name"]} belongs to a graph that is not active.')
        if not wf['blocks']:
            raise MissionRefused(f'{wf["name"]} has no skills yet.')
        return wf, graph, flow.with_pins(wf['blocks'], pins or {}, graph)

    def create(self, workflow_id, pins=None, robot_id=None, priority=None, schedule_id=None):
        """Queue a mission. pins: {goto block id: waypoint id} that differ from the workflow's."""
        wf, graph, blocks = self._ready_blocks(workflow_id, pins)
        bad = flow.problems(blocks, graph)
        if bad:
            bid, why = next(iter(bad.items()))
            raise MissionRefused(f'{flow.SKILL_NAME[flow.find(blocks, bid)["type"]]}: {why}.')
        rtype = wf.get('robot_type')
        if robot_id is not None:
            view = self._robot(robot_id)
            if view is None:
                raise MissionRefused(f'C2 does not know {robot_id}.')
            why = self._wrong_type(view, rtype)
            if why:
                raise MissionRefused(f'{robot_id} can\'t run this workflow: {why}.')
        m = {
            'mission_id': f'm_{uuid.uuid4().hex}', 'no': self._next_no(), 'name': wf['name'],
            'workflow_id': workflow_id, 'graph_id': graph['graph_id'],
            'priority': wf['priority'] if priority is None else priority, 'blocks': blocks,
            'want_robot': robot_id, 'robot_type': rtype, 'robot_id': None, 'state': 'queued',
            'need': None, 'queue_why': '', 'message': '', 'waiting': '', 'until': None,
            'at': None, 'laps': {}, 'steps': {}, 'done': 0,
            'total': flow.count(blocks), 'va': None, 'sound': None, 'alarm': False,
            'shots': [], 'anomalies': [], 'events': [], 'notice': None,
            'schedule_id': schedule_id, 'created_at': self._clock(), 'started_at': None,
            'ended_at': None, 'rev': 0, 'held': False, **copy.deepcopy(C2_FIELDS),
        }
        self._live[m['mission_id']] = m
        self._rt[m['mission_id']] = _Runtime()
        self._event(m, 'Created by a schedule' if schedule_id else 'Created')
        self._save(m)
        return self.view(m)

    def _next_no(self):
        if self._settings is not None:
            doc = self._settings.find_one_and_update(
                {'_id': 'mission_no'}, {'$inc': {'value': 1}}, upsert=True, return_document=True)
            return doc['value']
        self._last_no += 1
        return self._last_no

    # -- choosing a robot ----------------------------------------------------------------

    def mission_of(self, robot_id):
        """{mission_id, label, state} of the mission this robot is on, or None."""
        for m in self._live.values():
            if m['robot_id'] == robot_id and m['state'] in ('running', 'paused'):
                return {'mission_id': m['mission_id'], 'label': label_of(m), 'state': m['state'],
                        'step': step_name(flow.find(m['blocks'], m['at'])),
                        'done': m['done'], 'total': m['total'],
                        'need': bool(m['need'])}
        return None

    @staticmethod
    def _wrong_type(view, robot_type):
        have = (view.get('robot_info') or {}).get('type')
        if robot_type and have != robot_type:
            return f'it is a {have}, not a {robot_type}' if have else 'its type is not known'
        return None

    def _not_free(self, view, robot_type):
        """Why this robot can't take a mission now, or None."""
        st = view.get('status') or {}
        on = self.mission_of(view['robot_id'])
        run = self._ex.view_for(view['robot_id'], self._clock())
        batt = st.get('battery_percentage')
        why = self._wrong_type(view, robot_type) or blocker(view, 'navplan')
        if why:
            return why
        if on:
            return f'on mission {on["label"]}'
        if 'mission' not in view['skills']:
            return 'it has no mission executor yet'
        ending = self._ending(view['robot_id'])
        if ending:
            return f'still ending mission {label_of(ending)}'
        returning = self._ex.returning(view['robot_id'])
        if view['robot_id'] in self._freeing:
            return 'about to start another mission'
        if run is not None and run['state'] not in RUN_FINAL and not returning:
            return 'it has a route running'
        if st.get('localization_status') != 'localized':
            return 'not localized'
        if st.get('is_paused'):
            return 'paused'
        if not_walking(st):
            return 'not in walking mode'
        nav = st.get('navigation_state')
        if nav == 'station':
            return 'at a station: release it first'
        if nav in ('navigating', 'map_switching') and not returning:
            return 'driving on its own'
        if isinstance(batt, (int, float)) and batt < MIN_BATTERY:
            return f'battery {round(batt)}%, needs {MIN_BATTERY}%'
        return None

    def _ending(self, robot_id):
        """The mission that is over here while the robot has yet to confirm it, or None."""
        return next((m for m in self._owed.values() if m['robot_id'] == robot_id), None)

    async def _rank(self, blocks, robot_type, only=None):
        """Every robot (or `only`), best first: {robot_id, type, battery, why, length_m, able}.
        able: it has a mission executor, so waiting for it makes sense."""
        target = next((b for b in flow.gotos(blocks) if b['p'].get('pin')), None)
        out = []
        for view in self._registry.snapshot(time.time()):
            if only and view['robot_id'] != only:
                continue
            batt = (view.get('status') or {}).get('battery_percentage')
            c = {'robot_id': view['robot_id'], 'type': (view.get('robot_info') or {}).get('type'),
                 'battery': batt if view.get('online') else None, 'length_m': None,
                 'able': 'mission' in view['skills'],
                 'why': self._not_free(view, robot_type), 'missing': [
                     k for k in ('va', 'sound') if k not in view['skills']
                     and any(b['type'] == k and b['p']['on'] for b in flow.walk(blocks))]}
            if c['why'] is None and target:
                if self._is_at(c['robot_id'], target['p']['pin']):
                    c['length_m'] = 0.0
                    out.append(c)
                    continue
                try:
                    pv = await asyncio.to_thread(self._ex.plan, c['robot_id'], target['p']['pin'])
                    plan = pv[target['p']['mode']]
                    c['why'] = None if plan['ok'] else plan['reason']
                    c['length_m'] = plan.get('length_m') if plan['ok'] else None
                except RunRefused as exc:
                    c['why'] = str(exc)
            out.append(c)
        out.sort(key=lambda c: (c['why'] is not None, c['length_m'] or 0, -(c['battery'] or 0),
                                c['robot_id']))
        return out

    async def candidates(self, workflow_id, pins=None):
        """Who could run this workflow now, best first (for the New mission dialog)."""
        wf, _graph, blocks = self._ready_blocks(workflow_id, pins)
        return await self._rank(blocks, wf.get('robot_type'))

    def _is_at(self, robot_id, pin_id):
        pose = robot_pose((self._robot(robot_id) or {}).get('status'))
        graph = self._ex.graphs.active_graph() or {'pins': []}
        pin = next((p for p in graph['pins'] if p['id'] == pin_id), None)
        return bool(pose and pin) and pose['map'] == pin['map'] \
            and math.hypot(pin['x'] - pose['x'], pin['y'] - pose['y']) < AT_PIN_M

    def _queue(self):
        return sorted((m for m in self._live.values() if m['state'] == 'queued'),
                      key=lambda m: (-m['priority'], m['created_at'], m['no']))

    async def _dispatch(self):
        for m in self._queue():
            rt = self._rt[m['mission_id']]
            if self._clock() < rt.retry_at:
                continue
            ranked = await self._rank(m['blocks'], m['robot_type'], m['want_robot'])
            if m['state'] != 'queued':   # cancelled meanwhile
                continue
            free = [c['robot_id'] for c in ranked if c['why'] is None]
            asked = [r for r in free if self._clock() < rt.refused.get(r, (0.0,))[0]]
            best = next((r for r in free if r not in asked), None)
            view = self._robot(best) if best else None
            if view is not None and self._not_free(view, m['robot_type']) is None:
                if self._ex.returning(best):
                    rt.retry_at = math.inf
                    self._freeing.add(best)
                    self._spawn(self._take_returning(m, rt, best))
                else:
                    self._begin(m, best)
                continue
            rt.retry_at = self._clock() + DISPATCH_RETRY_SEC
            why = '; '.join([f'{r}: {rt.refused[r][2]}' for r in asked] + [
                f'{c["robot_id"]}: {c["why"]}' for c in ranked if c['why']]) \
                or 'no robots in the fleet'
            if why != m['queue_why']:
                m['queue_why'] = why
                self._save(m)

    async def _take_returning(self, m, rt, robot_id):
        """Stop a robot on its way to a charger, then start the mission on it."""
        try:
            await self._ex.stop_return(robot_id, f'Stopped for {label_of(m)}.')
        except (RunRefused, CommandTimeout, GatewayDown) as exc:
            log.warning('%s not stopped for %s: %s', robot_id, label_of(m), exc)
        finally:
            self._freeing.discard(robot_id)
            rt.retry_at = 0.0
        view = self._robot(robot_id)
        if m['state'] == 'queued' and view and not self._ex.is_active(robot_id) \
                and self._not_free(view, m['robot_type']) is None:
            self._begin(m, robot_id)
        elif not self._ex.is_active(robot_id) and not self.mission_of(robot_id):
            self.returns.arm(robot_id, 'Its last mission is over')   # nobody took it after all

    def _begin(self, m, robot_id):
        m.update(robot_id=robot_id, state='running', started_at=self._clock(), queue_why='')
        if robot_id not in self._rt[m['mission_id']].refused:   # else: once it takes it
            self._event(m, f'Started on {robot_id}')
        self._save(m)
        self._kick(m)

    # -- talking to the robot -------------------------------------------------------------

    async def _tell(self, m, op, **args):
        """(answered, ok, message) of a mission command."""
        rid = m['robot_id']
        reason = blocker(self._robot(rid), 'mission')
        if reason:
            return False, False, reason
        try:
            reply = await self._gw.request(rid, 'mission', {
                'op': op, 'mission_id': m['mission_id'], **args}, TIMEOUTS['mission'])
        except (CommandTimeout, GatewayDown) as exc:
            return False, False, str(exc)
        message = str(reply.get('message', ''))
        if reply.get('reached') is False:      # robot_agent could not ask the executor
            return False, False, message
        return True, plan_ok(reply), message

    def _kick(self, m):
        """Take the mission's next step on C2's side now, one at a time per mission."""
        rt = self._rt.get(m['mission_id'])
        if rt is None:
            return
        if rt.busy:
            rt.again = True
            return
        rt.busy = True

        async def go():
            try:
                rt.again = True
                while rt.again:
                    rt.again = False
                    await self._follow(m, rt)
            finally:
                rt.busy = False
        self._spawn(go())

    async def _follow(self, m, rt):
        view = self._robot(m['robot_id']) or {}
        if m['state'] in FINAL:
            await self._end_on_robot(m)
            return
        self._watch_link(m, rt, bool(view.get('online')))
        if not view.get('online') or m['state'] == 'queued':
            return
        if not m['sent']:
            await self._hand_over(m, rt)
            return
        if rt.check:
            answered, ok, _message = await self._tell(m, 'have')
            rt.check = not answered
            if answered and not ok and m['state'] in ('running', 'paused'):
                self._finish(m, 'failed', f'{m["robot_id"]} no longer has this mission')
                return
        if m['wish'] == 'pause':
            answered = m['state'] != 'running' or (await self._tell(m, 'pause'))[0]
            if not answered:
                await self._drop_run(m)
                return
            if m['wish']:
                m['wish'] = None
                self._save(m)
        if m['state'] == 'running' and m['want']:
            await self._lead(m, rt, m['want'])
        elif m['state'] == 'paused':
            await self._drop_run(m)

    def _watch_link(self, m, rt, online):
        """Note when the robot was last heard; tell the operator once when it is on its way."""
        if online:
            rt.offline_told = False
            if m['offline_since'] is not None:
                m['offline_since'] = None
                self._save(m)
            return
        now = self._clock()
        rt.check = True
        if m['offline_since'] is None:
            m['offline_since'] = now
            self._save(m)
        elif m['want'] and not rt.offline_told and now - m['offline_since'] > OFFLINE_TELL_SEC:
            rt.offline_told = True
            name = flow.find(m['blocks'], m['want']['block_id'])['p'].get('pin_name')
            self._notify(m, f'{m["robot_id"]} has been offline for {OFFLINE_TELL_SEC:.0f} s on '
                            f'the way to {name}', 'warning')

    async def _hand_over(self, m, rt):
        """Give the robot the whole mission. No answer: it may have it, so only ask again."""
        answered, ok, message = await self._tell(m, 'start', label=label_of(m),
                                                 blocks=m['blocks'])
        if not answered or m['sent'] or m['state'] != 'running':
            return
        rid = m['robot_id']
        if ok:
            m['sent'] = True
            if rid in rt.refused:
                self._event(m, f'Started on {rid}')
        else:
            _until, gap, said = rt.refused.get(rid, (0.0, REFUSED_SEC[0] / 2, None))
            gap = min(gap * 2, REFUSED_SEC[1])
            rt.refused[rid] = (self._clock() + gap, gap, message)
            if message != said:
                self._event(m, f'{rid} did not take it: {message}', 'warning')
            m.update(state='queued', robot_id=None, started_at=None, wish=None,
                     queue_why=message)
            rt.retry_at = self._clock() + POLL_SEC
        self._save(m)

    async def _end_on_robot(self, m):
        """The mission is over here: stop its route, and tell the robot until it confirms."""
        await self._drop_run(m)
        if m['owed'] and (await self._tell(m, 'cancel', why=m['message']))[0]:
            self._confirmed(m)

    def _confirmed(self, m):
        if m['owed']:
            m['owed'] = False
            self._save(m)
        self._owed.pop(m['mission_id'], None)
        self._rt.pop(m['mission_id'], None)

    # -- routes -------------------------------------------------------------------------------

    def _run_of(self, m):
        return self._ex.get_run(m['leg']['run_id']) if m['leg'] and m['leg']['run_id'] else None

    async def _drop_run(self, m):
        """End the mission's route on C2 when the mission no longer drives it."""
        run = self._run_of(m)
        if run is None or run['state'] in RUN_FINAL:
            return
        if m['done'] > m['leg']['done'] and m['state'] != 'cancelled':
            self._ex.settle(run['run_id'], f'Arrived at {run["target"]["name"]}.')
            return
        try:
            await self._ex.cancel(m['robot_id'], 'Stopped by the mission.')
        except (RunRefused, CommandTimeout, GatewayDown):
            pass   # the robot stops it by itself; the next tick looks again

    async def _lead(self, m, rt, want):
        """Get the robot to the waypoint it asks for."""
        if m['leg'] is None or m['leg']['visit'] != want['visit']:
            await self._drop_run(m)
            rt.lost = 0
            await self._start_run(m, want)
            return
        run, name = self._run_of(m), self._name_of(m, want)
        if run is None or run['message'] == RESTARTED:
            await self._start_run(m, want)
        elif run['state'] == 'completed':
            if self._clock() - run['ended_at'] > ARRIVED_GRACE_SEC:
                await self._tell(m, 'leg_over', visit=want['visit'], ok=True,
                                 message=f'Arrived at {name}')
        elif run['state'] == 'cancelled':
            await self._tell(m, 'pause', visit=want['visit'], why=FROM_DASHBOARD)
        elif run['state'] in RUN_FINAL:
            if run['lost'] and rt.lost < LOST_TRIES:
                if self._clock() - run['ended_at'] < LOST_SETTLE_SEC:
                    return
                rt.lost += 1
                await self._start_run(m, want)
                return
            await self._tell(m, 'leg_over', visit=want['visit'], ok=False,
                             message=run['message'])

    @staticmethod
    def _name_of(m, want):
        return flow.find(m['blocks'], want['block_id'])['p'].get('pin_name') or 'the waypoint'

    async def _start_run(self, m, want):
        rid, p = m['robot_id'], flow.find(m['blocks'], want['block_id'])['p']
        if ((self._robot(rid) or {}).get('status') or {}).get('is_paused'):
            return   # the robot shows it is waiting to be unpaused
        if self._is_at(rid, p['pin']):
            await self._tell(m, 'leg_over', visit=want['visit'], ok=True,
                             message=f'Already at {self._name_of(m, want)}')
            return
        try:
            # replace: whatever it still drives from a lost or restarted try
            run = await self._ex.start(rid, p['pin'], p['mode'], False, None,
                                       priority=m['priority'], replace=True,
                                       mission_id=m['mission_id'], visit=want['visit'])
        except (CommandTimeout, GatewayDown):
            return
        except RunRefused as exc:
            if (self._robot(rid) or {}).get('online'):   # else: again when it is back
                await self._tell(m, 'leg_over', visit=want['visit'], ok=False, message=str(exc))
            return
        m['leg'] = {'visit': want['visit'], 'run_id': run['run_id'], 'done': m['done']}
        self._save(m)

    # -- reports ------------------------------------------------------------------------------

    def on_report(self, robot_id, data):
        """From the MQTT thread."""
        if self._loop is not None:
            self._loop.call_soon_threadsafe(self.report, robot_id, data)

    def report(self, robot_id, data):
        """Bring the mission up to date with what its robot says, and confirm it."""
        mid, seq = data.get('mission_id'), data.get('seq')
        if not isinstance(mid, str) or not isinstance(seq, int):
            log.warning('bad mission report from %s', robot_id)
            return
        m = self._find(mid)
        if m is None or m['robot_id'] != robot_id:
            self._stranger(robot_id, mid, seq, data.get('state'))
            return
        if seq > m['seq']:
            before = copy.deepcopy(m)
            try:
                self._apply(m, data)
            except (KeyError, TypeError, ValueError, AttributeError) as exc:
                m.clear()
                m.update(before)
                log.warning('bad mission report from %s: %r', robot_id, exc)
                return
            saved = self._save(m)
        else:
            saved = mid not in self._unsaved or self._save(m)
        if saved:
            self._gw.publish(robot_id, 'mission_ack', {'mission_id': mid, 'seq': seq})
        if data.get('state') in FINAL:
            if m['state'] in FINAL:
                self._confirmed(m)
        elif m['state'] in FINAL and mid not in self._owed:
            m['owed'] = True      # it came back from a disk C2 thought was done with
            self._owed[mid] = m
            self._rt.setdefault(mid, _Runtime())
            self._save(m)
        self._kick(m)

    def _find(self, mid):
        m = self._live.get(mid) or self._owed.get(mid) or self._recent.get(mid)
        if m is None and self._col is not None:
            doc = self._col.find_one({'_id': mid})
            if doc and 'seq' in doc:
                m = {k: v for k, v in doc.items() if k != '_id'}
        return m

    def _stranger(self, robot_id, mid, seq, state):
        """A mission C2 has no record of, or gave to nobody: make the robot let go of it."""
        if state in FINAL:
            self._gw.publish(robot_id, 'mission_ack', {'mission_id': mid, 'seq': seq})
            return
        now, key = self._clock(), (robot_id, mid)
        if now - self._unknown.get(key, -math.inf) < UNKNOWN_EVERY_SEC:
            return
        self._unknown[key] = now
        log.warning('%s runs mission %s, unknown here: cancelling it', robot_id, mid)
        self._spawn(self._tell({'robot_id': robot_id, 'mission_id': mid}, 'cancel',
                               why='C2 does not know this mission'))

    def _apply(self, m, data):
        now, tag = self._clock(), str(data['clock'])
        skews = dict(m.get('skews') or {})
        # The way here only adds to it, so the smallest is the best
        skews[tag] = min(skews.get(tag, math.inf), now - float(data['sent_at']))
        m.update(seq=data['seq'], sent=True, skews=skews)

        def shift(clock):
            """How far off a robot clock was; one C2 never heard from is trusted."""
            skew = skews.get(clock, 0.0)
            return skew if abs(skew) > SKEW_SEC else 0.0

        def right(x):
            return min(max(x['at'] + shift(x['clock']), m.get('started_at') or 0.0), now)

        def placed(new, old, key):
            """Shots and anomalies come every time: a time once worked out stays."""
            known = {x[key]: x['at'] for x in old}
            return [{**x, 'at': known.get(x[key]) or right(x),
                     'place': self._place(x['pose'])[1]} for x in new]

        m['shots'] = placed(data['shots'], m.get('shots') or [], 'key')
        m['anomalies'] = placed(data['anomalies'], m.get('anomalies') or [], 'n')
        for e in data['events']:
            if e['n'] > m['seen_n']:
                m['seen_n'] = e['n']
                told = m['state'] in FINAL and e['text'] == m['message']   # C2's own words back
                text = f'Stopped on {m["robot_id"]}' if told else e['text']
                self._event(m, self._with_place(text, e.get('pose')), e['severity'],
                            at=right(e), block_id=e['block_id'], also=e.get('also') or [],
                            laps=e.get('laps') or [], source='robot')
                if e['notice']:
                    m['notice'] = {'text': m['events'][-1]['text'], 'at': now,
                                   'severity': e['severity']}
        m['events'].sort(key=lambda e: e['at'])
        if m['state'] in FINAL:
            m.update({k: data[k] for k in ('steps', 'va', 'sound')})
            return               # C2 ended it; what it did meanwhile still counts
        if data['state'] not in ('running', 'paused', *FINAL):
            raise ValueError(f'state {data["state"]!r}')
        m.update({k: data[k] for k in FROM_ROBOT})
        need = data['need']
        text = self._with_place(data['message'], (need or {}).get('pose'))
        m.update(state=data['state'], message=text, until=data['until'] and data['until'] + shift(tag),
                 need=need and {**need, 'at': right(need),
                                'text': self._with_place(need['text'], need.get('pose'))})
        if m['state'] != 'running':
            m['wish'] = None
        if m['state'] in FINAL:
            self._ended(m)

    def uploaded(self, mission_id, key):
        """The files of a shot or an incident are here (maybe long after the mission ended)."""
        m = self._find(mission_id)
        if m is not None and key not in m['uploaded']:
            m['uploaded'] = [*m['uploaded'], key]
            self._save(m)

    def taken_at(self, mission_id, key):
        """When a shot or an incident was, by C2's clock; None before its report is here."""
        m = self._find(mission_id) or {}
        return next((x['at'] for x in [*(m.get('shots') or []), *(m.get('anomalies') or [])]
                     if key in (x.get('key'), x.get('image'))), None)

    def poi_at(self, pose):
        return self._place(pose)[0]

    def _place(self, pose):
        """(POI id or None, a name) for a pose {map, x, y}."""
        graph = self._ex.graphs.active_graph()
        if not pose or not graph:
            return None, ''
        for p in graph['pins']:
            if p.get('type') == 'action' and p.get('source') != 'mapping' \
                    and p['map'] == pose['map'] \
                    and math.hypot(p['x'] - pose['x'], p['y'] - pose['y']) < AT_PIN_M:
                return p['id'], display_name(p, graph['pins'])
        return None, f'{self._ex.graphs.map_label(pose["map"])} ' \
                     f'({pose["x"]:.1f}, {pose["y"]:.1f})'

    def _with_place(self, text, pose):
        place = self._place(pose)[1] if pose else ''
        return f'{text} at {place}' if place else text

    # -- what operators do ----------------------------------------------------------------------

    def _get_live(self, mission_id, *states):
        m = self._live.get(mission_id)
        if m is None:
            if self.get(mission_id) is None:
                raise LookupError('unknown mission')
            raise MissionRefused('This mission has already ended.')
        if states and m['state'] not in states:
            raise MissionRefused(f'This mission is {m["state"]}.')
        return m

    async def _until(self, m, changed):
        """Give the robot's report a moment to arrive."""
        for _ in range(REPORT_POLLS):
            if changed():
                return
            await self._sleep(POLL_SEC)

    async def pause(self, mission_id):
        """Pause it now, or as soon as the robot is back."""
        m = self._get_live(mission_id, 'running')
        rid = m['robot_id']
        answered, ok, message = await self._tell(m, 'pause') if m['sent'] else (False, False, '')
        if answered and not ok and m['state'] == 'running':
            self._rt[mission_id].check = True
            raise MissionRefused(f'{rid} did not pause: {message}.')
        if answered:
            await self._until(m, lambda: m['state'] != 'running')
        elif m['state'] == 'running' and not m['wish']:
            m['wish'] = 'pause'
            self._event(m, f'Pausing as soon as {rid} can be reached')
            self._save(m)
            self._kick(m)          # its route can be stopped even without the executor
        return self.view(m)

    async def resume(self, mission_id, skip=False, why=''):
        """Carry on: the current skill again, or (skip) the next one. why: kept in the log."""
        m = self._get_live(mission_id, 'paused', 'running')
        rid = m['robot_id']
        if m['state'] == 'running':
            if not m['wish']:
                raise MissionRefused('This mission is running.')
            m['wish'] = None
            self._event(m, 'Pause taken back')
            self._save(m)
            return self.view(m)
        await self._drop_run(m)
        run = self._ex.view_for(rid, self._clock())
        if run is not None and run['state'] not in RUN_FINAL:
            raise MissionRefused(f'{rid} is still driving: wait for it to stop, or cancel its '
                                 'route.')
        answered, ok, message = await self._tell(m, 'resume', skip=bool(skip), why=why)
        if not answered:
            raise MissionRefused(f"{rid} can't be reached: {message}")
        if not ok:
            raise MissionRefused(f'{rid} {message}')
        await self._until(m, lambda: m['state'] != 'paused')
        return self.view(m)

    async def cancel(self, mission_id, why=''):
        """End it here at once; the robot is told until it confirms. why: kept in the log."""
        why = why.strip()
        m = self._get_live(mission_id)
        started = m['state'] != 'queued'
        if started:
            m['owed'] = True
            self._owed[mission_id] = m
            if not (self._robot(m['robot_id']) or {}).get('online'):
                self._event(m, f'{m["robot_id"]} is offline: it carries on until it hears this',
                            'warning')
        self._finish(m, 'cancelled', 'Cancelled by the operator' + (f': {why}' if why else ''))
        if started:
            await self._end_on_robot(m)
        return self.view(m)

    def _finish(self, m, state, message):
        """End a mission from C2's side."""
        if m['at'] and m['steps'].get(m['at']) in ('running', 'waiting'):
            m['steps'][m['at']] = 'failed' if state == 'failed' else 'skipped'
        need = m['need']
        m.update(state=state, need=None, waiting='', until=None, message=message, wish=None,
                 want=None)
        if state == 'failed':
            self._event(m, message, 'error')
        else:
            self._event(m, message, block_id=None,
                        also=[b for b in (m['at'], need.get('va')) if b] if need else [])
        self._ended(m)
        self._save(m)

    def _ended(self, m):
        mid = m['mission_id']
        m.update(ended_at=self._clock(), offline_since=None)
        over = {'completed': 'is complete', 'cancelled': 'was cancelled'}.get(m['state'])
        if over and m['robot_id']:      # a queued one never had a robot
            self.returns.arm(m['robot_id'], f'{label_of(m)} {over}')
        self._live.pop(mid, None)
        self._recent[mid] = m
        while len(self._recent) > RECENT_KEPT:
            self._recent.pop(next(iter(self._recent)))
        if not m['owed']:
            self._rt.pop(mid, None)
            if m['leg']:
                self._spawn(self._drop_run(m))

    # -- records and views ------------------------------------------------------------------

    def _robot(self, robot_id):
        return self._registry.get(robot_id, time.time())

    def _notify(self, m, text, severity='info'):
        """A message shown to operators on every page."""
        m['notice'] = {'text': text, 'at': self._clock(), 'severity': severity}
        self._event(m, text, severity)
        self._save(m)

    def _event(self, m, text, severity='info', at=None, block_id=HERE, also=(), laps=None,
               source='c2'):
        """block_id: the skill it belongs to, None for the mission itself. also: others it is
        about. laps: which lap of each repeat around the skill."""
        at = self._clock() if at is None else at
        block_id = m['at'] if block_id is HERE else block_id
        block = flow.find(m['blocks'], block_id)
        if laps is None:
            laps = [m['laps'][b['id']] for b in flow.path_to(m['blocks'], block_id)
                    if b['type'] == 'repeat' and b['id'] in m['laps']]
        m['events'] = [*m['events'], {'at': at, 'severity': severity, 'text': text,
                                      'block_id': block_id, 'also': list(also),
                                      'laps': laps}][-EVENTS_KEPT:]
        if self.event_log is not None:
            skill = f'[{flow.SKILL_NAME[block["type"]]}] ' if block else ''
            self.event_log.add(m['robot_id'], severity, 'mission', f'{label_of(m)}: {skill}{text}',
                               source=source, at=at, mission_id=m['mission_id'],
                               data={'mission': label_of(m), 'state': m['state']})

    def _save(self, m):
        """True once Mongo has it."""
        m['rev'] += 1
        if self._col is None:
            return True
        try:
            self._col.replace_one({'_id': m['mission_id']}, {**m, '_id': m['mission_id']},
                                  upsert=True)
        except Exception as exc:  # noqa: BLE001  it goes on; Mongo catches up next change
            log.warning('mission %s not saved: %s', m['mission_id'], exc)
            self._unsaved.add(m['mission_id'])
            return False
        self._unsaved.discard(m['mission_id'])
        return True

    @staticmethod
    def view(m):
        return {k: copy.deepcopy(m.get(k)) for k in FULL_KEYS}

    @staticmethod
    def summary(m):
        out = {k: copy.deepcopy(m.get(k)) for k in SUMMARY_KEYS}
        out['label'] = label_of(m)
        out['step'] = step_name(flow.find(m['blocks'], m['at']))
        out['skill'] = skill_now(m)
        out['shots'] = len(m['shots'])
        out['anomalies'] = len(m['anomalies'])
        out['anomaly'] = {k: m['anomalies'][-1][k] for k in ('n', 'kind')} \
            if m['anomalies'] else None
        return out

    def summaries(self):
        """Live missions (the queue in the order it will start), then ones that just ended."""
        going = sorted((m for m in self._live.values() if m['state'] != 'queued'),
                       key=lambda m: (m['need'] is None, m['started_at'] or 0))
        ended = sorted(self._recent.values(), key=lambda m: -m['ended_at'])
        return [self.summary(m) for m in (*going, *self._queue(), *ended)]

    def get(self, mission_id):
        m = self._live.get(mission_id) or self._recent.get(mission_id)
        if m is None and self._col is not None:
            m = self._col.find_one({'_id': mission_id})
        return self.view(m) if m else None

    def last_workflow(self):
        """The workflow of the newest mission a person started on the active graph, or None."""
        mine = {'schedule_id': None,
                'graph_id': (self._ex.graphs.active_graph() or {}).get('graph_id')}
        if self._col is not None:
            m = self._col.find_one(mine, {'workflow_id': 1}, sort=[('created_at', -1)])
        else:
            m = max((m for m in (*self._live.values(), *self._recent.values())
                     if all(m[k] == v for k, v in mine.items())),
                    key=lambda m: m['no'], default=None)
        return m and m['workflow_id']

    def going_for(self, schedule_id):
        """The live mission a schedule started, or None."""
        return next((m for m in self._live.values() if m['schedule_id'] == schedule_id), None)

    def scheduled(self, start, end):
        """Missions schedules created in [start, end), oldest first."""
        at = {'$gte': start, '$lt': end}
        if self._col is None:
            return []
        docs = self._col.find({'schedule_id': {'$ne': None}, 'created_at': at})
        return [self.summary(m) for m in docs.sort('created_at', 1).limit(2000)]

    def history(self, robots=None, states=None, workflow=None, since=None, until=None,
                text=None, before=None, limit=50):
        """Ended missions, newest first: {missions, next}. before: a previous `next`."""
        if self._col is None:
            ended = sorted(self._recent.values(), key=lambda m: -m['ended_at'])
            return {'missions': [self.summary(m) for m in ended[:limit]], 'next': None}
        q = {'state': {'$in': [s for s in (states or FINAL) if s in FINAL]}}
        if robots:
            q['robot_id'] = {'$in': list(robots)}
        if workflow:
            q['workflow_id'] = workflow
        at = {**({'$gte': since} if since is not None else {}),
              **({'$lte': until} if until is not None else {})}
        if at:
            q['ended_at'] = at
        ands = [q]
        words = (text or '').strip()
        if words:
            rx = {'$regex': re.escape(words.lstrip('#')), '$options': 'i'}
            either = [{'name': rx}, {'message': rx}]
            if words.lstrip('#').isdigit():
                either.append({'no': int(words.lstrip('#'))})
            ands.append({'$or': either})
        if before:
            try:
                b_at, b_id = before.split('|', 1)
                b_at = float(b_at)
            except ValueError as exc:
                raise ValueError(f'bad cursor {before!r}') from exc
            ands.append({'$or': [{'ended_at': {'$lt': b_at}},
                                 {'ended_at': b_at, '_id': {'$lt': b_id}}]})
        docs = list(self._col.find({'$and': ands}).sort([('ended_at', -1), ('_id', -1)])
                    .limit(limit + 1))
        more, docs = len(docs) > limit, docs[:limit]
        return {'missions': [self.summary(m) for m in docs],
                'next': f'{docs[-1]["ended_at"]!r}|{docs[-1]["_id"]}' if more else None}
