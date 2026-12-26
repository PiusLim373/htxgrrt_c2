"""Missions end to end: C2's engine and the robots' own executors (mission_core on c2_mock robots)
in simulated time (no network, no Mongo)."""

import asyncio
import itertools
import json
import math
import tempfile
import time
from pathlib import Path

import pytest

from c2_fleet.commands import CommandTimeout
from c2_fleet.missions import MissionEngine, MissionRefused
from c2_fleet.runs import RunRefused

pytest.importorskip('c2_mock.robot')
from c2_mock.mission import Body, drive  # noqa: E402
from c2_mock.robot import done_future  # noqa: E402
from mission_core.clock import Clock  # noqa: E402
from mission_core.executor import MissionExecutor  # noqa: E402
from mission_core.store import Store  # noqa: E402

from test_traffic_sim import XY, Sim, SimGateway, run_async

_ids = itertools.count(1)


@pytest.fixture(autouse=True)
def plan_inline(monkeypatch):
    """Simulated time must not run on while a route is planned in a real thread."""
    async def now(fn, *args):
        return fn(*args)
    monkeypatch.setattr(asyncio, 'to_thread', now)


def b(btype, lane=None, **p):
    out = {'id': f'b_{next(_ids)}', 'type': btype, 'p': p}
    return out if lane is None else {**out, 'blocks': lane}


def goto(pin, on_fail='intervene', mode='through'):
    return b('goto', pin=pin, pin_name=pin or '', mode=mode, on_fail=on_fail)


def wait(sec):
    return b('wait', sec=sec)


def photos(on_fail='skip'):
    return b('photos', on_fail=on_fail)


def va(on=True, then='intervene', lane=()):
    return b('va', list(lane), on=on, detect=['intrusion'], next=then)


def sound(clip='siren', play='loop', on=True):
    return b('sound', on=on, clip=clip, play=play)


class SimBody(Body):
    """The mock's body; `fail` holds what the robot refuses."""

    def __init__(self, sim, robot):
        super().__init__(robot)
        self.sim, self.rid = sim, robot.cfg.robot_id

    def _do(self, kind, args, fn):
        self.sim.gw.calls.append((self.rid, kind, args))
        return done_future((False, f'{kind} broke', 0)) if kind in self.sim.gw.fail else fn()

    def photos(self, folder):
        return self._do('photos', {}, lambda: super(SimBody, self).photos(folder))

    def va(self, on, detect):
        return self._do('va', {'on': on}, lambda: super(SimBody, self).va(on, detect))

    def sound(self, on, clip, play):
        return self._do('sound', {'on': on, 'clip': clip},
                        lambda: super(SimBody, self).sound(on, clip, play))

    def pause(self, on):
        return self._do('pause', {'paused': on}, lambda: super(SimBody, self).pause(on))


class SimLink:
    """The robot's way to C2: messages are lost while it is offline."""

    def __init__(self, sim, rid):
        self.sim, self.rid = sim, rid

    def online(self):
        return self.rid not in self.sim.gw.offline

    def report(self, data):
        if self.online() and not self.sim.gw.loses('report'):
            self.sim.reports.append((self.rid, data))

    def upload(self, mission_id, key, folder, at, pose):
        if not self.online() or not list(folder.iterdir()):
            return done_future('retry')
        self.sim.uploads.append((mission_id, key))
        self.sim.eng.uploaded(mission_id, key)
        return done_future('saved')


class Gateway(SimGateway):
    """Also mission commands. `offline` robots hear nothing; lose(kind): the next one is lost."""

    def __init__(self, sim):
        super().__init__(sim.robots)
        self.sim = sim
        self.fail = frozenset()
        self.offline = set()
        self.losing = []
        self.no_executor = set()         # robot_agent is up there, the executor is not
        self.chance = lambda: False      # any message may be lost

    def lose(self, *kinds):
        self.losing += kinds

    def loses(self, kind):
        if kind in self.losing:
            self.losing.remove(kind)
            return True
        return self.chance()

    async def request(self, robot_id, kind, args, timeout):
        op = f'{kind}:{args["op"]}' if kind == 'mission' else kind
        if robot_id in self.offline or self.loses(op):
            await self.sim._nap(0)
            raise CommandTimeout(f'no answer from {robot_id} to {kind}')
        ex = self.sim.execs[robot_id]
        if robot_id in self.no_executor and (kind == 'mission' or args.get('mission')):
            await self.sim._nap(0)
            return {'success': False, 'message': 'no executor', 'reached': False}
        if kind == 'mission':
            self.calls.append((robot_id, op, args))
            fut = ex.command(args['op'], json.loads(json.dumps(args)))
            while not fut.done():
                await self.sim._nap(0)
            ok, msg = fut.result()
            out = {'success': ok, 'message': msg}
        elif kind == 'navplan':
            self.calls.append((robot_id, kind, args))
            if self.gate is not None:
                await self.gate.wait()
            ok, msg = drive(ex, self.robots[robot_id], args)
            out = {'success': ok, 'message': msg}
        else:
            out = await super().request(robot_id, kind, args, timeout)
        if self.loses(op + ' reply'):
            raise CommandTimeout(f'no answer from {robot_id} to {kind}')
        return out

    def publish(self, robot_id, kind, args):
        if kind == 'mission_ack' and robot_id not in self.offline and not self.loses(kind):
            self.sim.execs[robot_id].ack(args['mission_id'], args['seq'])


class MSim(Sim):

    def __init__(self, starts, skills=('va', 'sound'), workflows=()):
        super().__init__(starts)
        self.gw = Gateway(self)
        self.ex._gw = self.gw
        self.robot_skills = skills
        self.disk = Path(tempfile.mkdtemp())
        self.clocks = {rid: 0.0 for rid in starts}     # how wrong each robot's clock is
        self.power = {rid: 1 for rid in starts}        # goes up with every power cycle
        self.reports, self.uploads, self.execs = [], [], {}
        for k, rid in enumerate(starts):
            self.registry.handshake(rid, {'type': 'quadruped'}, f'10.0.0.{10 + k}', 3001, 9090,
                                    1.0, cameras=['front'], skills=('mission', *skills))
            self.boot(rid)
        self.flows = {}
        self.eng = self.engine()

    def engine(self):
        return MissionEngine(self.registry, self.gw, self.ex, self.flows.get,
                             clock=lambda: self.t, sleep=self._nap)

    def boot(self, rid):
        """(Re)start the robot's executor from its disk."""
        self.execs[rid] = MissionExecutor(
            SimBody(self, self.robots[rid]), SimLink(self, rid), Store(self.disk / rid),
            self.robot_skills, clock=Clock(lambda: self.t + self.clocks[rid], lambda: self.t,
                                           f'{rid}boot{self.power[rid]}'))

    def feed(self):
        for rid, r in self.robots.items():
            if hasattr(self, 'gw') and rid in getattr(self.gw, 'offline', ()):
                self.registry.on_status(rid, r.status(self.t), 0.0)   # long ago: offline
            else:
                self.registry.on_status(rid, r.status(self.t), time.time())
        for ex in getattr(self, 'execs', {}).values():
            ex.tick()
        sending, self.reports = getattr(self, 'reports', []), []
        for rid, data in sending:
            self.eng.report(rid, json.loads(json.dumps(data)))

    async def _nap(self, _sec):
        """Until simulated time moves on."""
        t = self.t
        while self.t == t:
            await asyncio.sleep(0)

    async def up(self):
        await self.ex.load()
        await self.eng.load()
        self.feed()

    def flow(self, *blocks, priority=50, **over):
        wid = f'w_{next(_ids)}'
        self.flows[wid] = {'_id': wid, 'name': 'Patrol', 'graph_id': 'g1', 'priority': priority,
                           'blocks': list(blocks), **over}
        return wid

    def new(self, *blocks, robot=None, **kw):
        return self.eng.create(self.flow(*blocks, **kw), robot_id=robot)['mission_id']

    async def until(self, done, limit=300.0):
        """Like run_until, with the mission engine ticking too."""
        end = self.t + limit

        async def ticker():
            while True:
                await self.eng.tick()
                await self._nap(0)
        task = asyncio.create_task(ticker())
        try:
            return await self.run_until(done, limit=end)
        finally:
            task.cancel()

    async def ask(self, coro, limit=60):
        """An operator's click: time runs on until it is answered."""
        task = asyncio.create_task(coro)
        assert await self.until(task.done, limit=limit)
        return task.result()

    async def resume(self, mid, **kw):
        return await self.ask(self.eng.resume(mid, **kw))

    async def pause(self, mid):
        return await self.ask(self.eng.pause(mid))

    async def cancel(self, mid):
        return await self.ask(self.eng.cancel(mid))

    def anomaly(self, rid, i, kind='intrusion'):
        self.execs[rid].anomaly({'id': i, 'kind': kind, 'score': 0.9, 'image': ''})

    def m(self, mid):
        return self.eng.get(mid)

    def state(self, mid):
        return self.m(mid)['state']

    def nav(self, rid):
        return self.robots[rid].status(self.t)['navigation_state']

    def paused(self, rid):
        return self.robots[rid].status(self.t)['is_paused']

    def near(self, rid, pid):
        (x, y), (px, py) = self.pose(rid), XY[pid]
        return math.hypot(x - px, y - py) < 0.5

    def sent(self, kind):
        return [a for _r, k, a in self.gw.calls if k == kind]

    def said(self, mid):
        return ' | '.join(e['text'] for e in self.m(mid)['events'])


def scenario(starts, fn, **kw):
    sim = MSim(starts, **kw)

    async def go():
        await sim.up()
        await fn(sim)
    run_async(go())
    return sim


# -- a whole mission -----------------------------------------------------------------------

def test_patrol_with_repeat_photos_and_wait():
    async def go(sim):
        mid = sim.new(b('repeat', [goto('P1'), photos(), goto('P2'), photos()], times=2), wait(5),
                      goto('H1'))
        assert sim.state(mid) == 'queued'
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        m = sim.m(mid)
        assert (m['done'], m['total'], len(m['shots'])) == (10, 10, 4)
        assert [s['place'] for s in m['shots']] == ['P1', 'P2', 'P1', 'P2']
        assert set(m['steps'].values()) == {'done'}
        # No station between legs, and free for the next job afterwards
        assert {p['end_action'] for p in sim.gw.navplans('r1')} <= {'wait', 'idle'}
        assert await sim.until(lambda: sim.nav('r1') == 'idle', limit=20)
        assert sim.near('r1', 'H1')
    scenario({'r1': 'H1'}, go)


def test_starting_where_the_robot_already_stands():
    async def go(sim):
        mid = sim.new(goto('P1'), goto('P1'), wait(1))
        assert await sim.until(lambda: sim.state(mid) == 'completed'), sim.said(mid)
    scenario({'r1': 'P1'}, go)


# -- choosing a robot -----------------------------------------------------------------------

def test_nearest_free_robot_wins():
    async def go(sim):
        mid = sim.new(goto('P1'))
        assert await sim.until(lambda: sim.state(mid) != 'queued', limit=5)
        assert sim.m(mid)['robot_id'] == 'r2'
    scenario({'r1': 'H1', 'r2': 'T'}, go)


def test_low_battery_and_paused_robots_are_passed_over():
    async def go(sim):
        sim.robots['r2'].battery_set(20)
        sim.robots['r3'].pause(True)
        sim.feed()
        ranked = await sim.eng.candidates(sim.flow(goto('P1')))
        assert [c['robot_id'] for c in ranked][0] == 'r1'
        why = {c['robot_id']: c['why'] for c in ranked}
        assert why == {'r1': None, 'r2': 'battery 20%, needs 30%', 'r3': 'paused'}
    scenario({'r1': 'H1', 'r2': 'T', 'r3': 'K1'}, go)


def test_assigned_robot_is_waited_for_and_priority_goes_first():
    async def go(sim):
        first = sim.new(wait(10), robot='r1')
        assert await sim.until(lambda: sim.state(first) == 'running', limit=5)
        low = sim.new(wait(1), robot='r1')
        high = sim.new(wait(3), robot='r1', priority=90)
        assert await sim.until(lambda: bool(sim.m(low)['queue_why']), limit=5)
        assert 'on mission Patrol #1' in sim.m(low)['queue_why']
        assert [s['mission_id'] for s in sim.eng.summaries()] == [first, high, low]
        assert await sim.until(lambda: sim.state(high) == 'running')
        assert sim.state(first) == 'completed' and sim.state(low) == 'queued'
        assert await sim.until(lambda: sim.state(low) == 'completed')
    scenario({'r1': 'H1', 'r2': 'H2'}, go)


def test_robot_type():
    async def go(sim):
        wid = sim.flow(wait(1), robot_type='humanoid')
        with pytest.raises(MissionRefused, match='not a humanoid'):
            sim.eng.create(wid, robot_id='r1')
        mid = sim.eng.create(wid)['mission_id']
        assert not await sim.until(lambda: sim.state(mid) != 'queued', limit=5)
    scenario({'r1': 'H1'}, go)


def test_refused_when_not_set_up():
    async def go(sim):
        lost = goto('gone')
        wid = sim.flow(lost)
        with pytest.raises(MissionRefused, match='gone is no longer on the graph'):
            sim.eng.create(wid)
        assert sim.eng.create(wid, pins={lost['id']: 'P2'})['blocks'][0]['p']['pin'] == 'P2'
        with pytest.raises(MissionRefused, match='not active'):
            sim.eng.create(sim.flow(wait(1), graph_id='g2'))
        with pytest.raises(MissionRefused, match='no skills'):
            sim.eng.create(sim.flow())
    scenario({'r1': 'H1'}, go)


# -- pausing and ending ---------------------------------------------------------------------

def driving(sim, rid='r1'):
    return lambda: sim.nav(rid) == 'navigating'


def test_pause_stops_on_the_spot_and_resume_goes_on():
    async def go(sim):
        mid = sim.new(goto('P1'), wait(1))
        assert await sim.until(driving(sim))
        await sim.until(lambda: False, limit=6)
        await sim.pause(mid)
        assert await sim.until(lambda: sim.nav('r1') == 'paused', limit=3)
        assert sim.robots['r1']._nav == 'canceled'   # its route is gone too, under the pause
        at = sim.pose('r1')
        await sim.until(lambda: False, limit=20)
        assert sim.pose('r1') == at and sim.state(mid) == 'paused' and sim.m(mid)['need'] is None
        await sim.resume(mid)
        assert await sim.until(lambda: sim.state(mid) == 'completed')
    scenario({'r1': 'H1'}, go)


def test_pause_while_the_route_is_being_sent():
    async def go(sim):
        sim.gw.gate = asyncio.Event()
        mid = sim.new(goto('P1'))
        assert await sim.until(lambda: sim.sent('navplan'), limit=5)
        pausing = asyncio.create_task(sim.eng.pause(mid))
        await sim.until(lambda: False, limit=2)
        sim.gw.gate.set()
        await sim.until(pausing.done, limit=20)
        await sim.until(lambda: False, limit=10)
        assert sim.nav('r1') != 'navigating' and sim.state(mid) == 'paused'
        await sim.resume(mid)
        assert await sim.until(lambda: sim.state(mid) == 'completed')
    scenario({'r1': 'H1'}, go)


def test_cancel_queued_and_running():
    async def go(sim):
        a = sim.new(va(), sound('announcement'), goto('P1'))
        q = sim.new(wait(1), robot='r1')
        await sim.cancel(q)
        assert sim.state(q) == 'cancelled' and sim.m(q)['started_at'] is None
        assert await sim.until(driving(sim))
        await sim.cancel(a)
        assert await sim.until(lambda: sim.nav('r1') == 'canceled', limit=3)
        assert sim.sent('va')[-1] == {'on': False} and sim.sent('sound')[-1]['on'] is False
        with pytest.raises(MissionRefused, match='already ended'):
            await sim.pause(a)
        with pytest.raises(LookupError):
            await sim.pause('m_nope')
    scenario({'r1': 'H1'}, go)


def test_dashboard_cancel_pauses_and_manual_sends_are_refused():
    async def go(sim):
        mid = sim.new(goto('P1'))
        assert await sim.until(driving(sim))
        with pytest.raises(RunRefused, match='on mission Patrol #1'):
            await sim.ex.start('r1', 'P2', 'through', False, None, replace=True)
        await sim.ex.cancel('r1')
        assert await sim.until(lambda: sim.state(mid) == 'paused', limit=5)
        assert 'Dashboard' in sim.m(mid)['message'] and sim.m(mid)['need'] is None
        # While paused the operator may drive it, and the mission waits for that
        assert await sim.until(lambda: sim.paused('r1'), limit=5)
        sim.robots['r1'].pause(False)
        sim.feed()
        run = await sim.ex.start('r1', 'S1', 'through', False, None)
        with pytest.raises(MissionRefused, match='still driving'):
            await sim.resume(mid)
        sim.tracked.append(run['run_id'])
        assert await sim.until(lambda: sim.ended(run))
        await sim.resume(mid)
        assert await sim.until(lambda: sim.state(mid) == 'completed')
    scenario({'r1': 'H1'}, go)


def test_traffic_leaves_a_mission_robot_alone():
    async def go(sim):
        mid = sim.new(goto('P1'), wait(60), robot='r1')
        assert await sim.until(lambda: sim.m(mid)['until'] is not None)
        sim.gw.calls.clear()
        other = await sim.go('r2', 'P1')
        await sim.until(lambda: False, limit=40)
        assert not sim.gw.navplans('r1')
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        # Its spot is wanted: now it may be moved
        assert await sim.until(lambda: sim.ended(other))
    scenario({'r1': 'T', 'r2': 'H2'}, go)


# -- failures --------------------------------------------------------------------------------

def test_failure_choices():
    async def go(sim):
        sim.gw.fail = {'photos'}
        skip = sim.new(photos('skip'), robot='r1')
        assert await sim.until(lambda: sim.state(skip) == 'completed')
        fail = sim.new(photos('fail'), robot='r1')
        assert await sim.until(lambda: sim.state(fail) == 'failed')
        assert sim.m(fail)['message'] == 'Take photos failed: photos broke'
        sim.gw.calls.clear()
        retry = sim.new(photos('retry'), wait(1), robot='r1')
        assert await sim.until(lambda: sim.state(retry) == 'paused')
        assert len(sim.sent('photos')) == 2 and sim.m(retry)['need']['kind'] == 'failed'
        # Redo fails again, then next skill
        await sim.resume(retry)
        assert await sim.until(lambda: sim.state(retry) == 'paused')
        await sim.resume(retry, skip=True)
        assert await sim.until(lambda: sim.state(retry) == 'completed')
        assert list(sim.m(retry)['steps'].values()) == ['skipped', 'done']
    scenario({'r1': 'P1'}, go)


def test_failed_goal_asks_for_help_then_redo():
    async def go(sim):
        mid = sim.new(goto('P1'))
        assert await sim.until(driving(sim))
        sim.robots['r1'].fail_goal()
        assert await sim.until(lambda: sim.state(mid) == 'paused')
        assert sim.m(mid)['need']['kind'] == 'failed'
        await sim.resume(mid)
        assert await sim.until(lambda: sim.state(mid) == 'completed')
    scenario({'r1': 'H1'}, go)


def test_paused_robot_is_waited_for():
    async def go(sim):
        mid = sim.new(wait(3), goto('P1'))
        assert await sim.until(lambda: sim.state(mid) == 'running')
        sim.robots['r1'].pause(True)
        assert await sim.until(lambda: 'unpause' in sim.m(mid)['waiting'])
        await sim.until(lambda: False, limit=60)
        assert sim.state(mid) == 'running'
        sim.robots['r1'].pause(False)
        assert await sim.until(lambda: sim.state(mid) == 'completed')
    scenario({'r1': 'H1'}, go)


def test_ask_and_notify():
    async def go(sim):
        mid = sim.new(b('notify', text='Starting'), b('ask', text='Door open?'), wait(1))
        assert await sim.until(lambda: sim.state(mid) == 'paused')
        m = sim.m(mid)
        assert m['need']['kind'] == 'ask' and m['need']['text'] == 'Door open?'
        assert m['notice']['text'] == 'Starting'
        await sim.resume(mid)
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        assert set(sim.m(mid)['steps'].values()) == {'done'}
    scenario({'r1': 'H1'}, go)


def test_robot_without_va_or_sound_skips_them():
    async def go(sim):
        mid = sim.new(va(), sound(), wait(1))
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        assert not sim.sent('va') and not sim.sent('sound')
        assert 'no video analytics yet: skipped' in sim.said(mid)
    scenario({'r1': 'H1'}, go, skills=())


# -- anomalies --------------------------------------------------------------------------------

def test_anomaly_stops_runs_the_lane_and_waits():
    async def go(sim):
        watch = va(lane=[sound('siren', 'until_resolved'), photos()])
        mid = sim.new(watch, sound('announcement', 'loop'), goto('P1'))
        assert await sim.until(driving(sim))
        sim.anomaly('r1', 'x', 'fire')      # not looked for
        sim.anomaly('r1', 'a')
        assert await sim.until(lambda: sim.state(mid) == 'paused', limit=2)
        assert sim.m(mid)['need']['kind'] == 'anomaly'
        sim.anomaly('r1', 'a')  # the same one again
        assert await sim.until(lambda: len(sim.m(mid)['shots']) == 1, limit=10)
        assert sim.nav('r1') == 'canceled' and len(sim.m(mid)['anomalies']) == 1
        assert sim.eng.summaries()[0]['anomaly'] == {'n': 1, 'kind': 'intrusion'}
        assert sim.sent('sound')[-1]['clip'] == 'siren'
        assert sim.m(mid)['steps'][sim.m(mid)['at']] == 'waiting'
        await sim.resume(mid)
        assert await sim.until(lambda: sim.sent('sound')[-1]['clip'] == 'announcement', limit=5)
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        assert sim.near('r1', 'P1')
    scenario({'r1': 'H1'}, go)


def test_anomaly_report_only_keeps_going():
    async def go(sim):
        mid = sim.new(va(then='report', lane=[b('notify', text='Look at the gate')]), goto('P1'),
                      va(on=False), wait(2))
        assert sim.eng.summaries()[0]['anomaly'] is None
        assert await sim.until(driving(sim))
        sim.anomaly('r1', 'a')
        assert sim.state(mid) == 'running'
        await sim.until(lambda: False, limit=1)
        assert sim.m(mid)['notice']['text'] == 'Look at the gate'
        assert await sim.until(lambda: sim.m(mid)['until'] is not None)
        sim.anomaly('r1', 'b')   # switched off by now
        assert len(sim.m(mid)['anomalies']) == 1
        assert await sim.until(lambda: sim.state(mid) == 'completed')
    scenario({'r1': 'H1'}, go)


def test_paused_by_hand_on_the_way_is_shown():
    async def go(sim):
        mid = sim.new(goto('P2'))
        assert await sim.until(lambda: sim.nav('r1') == 'navigating')
        sim.robots['r1'].pause(True)
        assert await sim.until(lambda: 'paused' in sim.m(mid)['waiting'], limit=20)
        sim.robots['r1'].pause(False)
        assert await sim.until(lambda: sim.state(mid) == 'completed'), sim.said(mid)
        assert sim.m(mid)['waiting'] == ''
    scenario({'r1': 'H1'}, go)


# -- pausing a mission pauses its robot ---------------------------------------------------------

def test_pause_pauses_the_robot_and_resume_unpauses_it():
    async def go(sim):
        mid = sim.new(goto('P1'), wait(1))
        assert await sim.until(driving(sim))
        await sim.pause(mid)
        assert sim.paused('r1') and sim.sent('pause') == [{'paused': True}]
        await sim.until(lambda: False, limit=5)
        await sim.resume(mid)
        assert not sim.paused('r1') and sim.sent('pause')[-1] == {'paused': False}
        assert await sim.until(lambda: sim.state(mid) == 'completed'), sim.said(mid)
        assert 'unpause it' not in sim.said(mid)
    scenario({'r1': 'H1'}, go)


def test_resume_is_refused_when_the_robot_will_not_unpause():
    async def go(sim):
        mid = sim.new(goto('P1'))
        assert await sim.until(driving(sim))
        await sim.pause(mid)
        sim.robots['r1'].fall()
        with pytest.raises(MissionRefused, match="r1 can't be unpaused.*walking"):
            await sim.resume(mid)
        assert sim.state(mid) == 'paused' and sim.paused('r1')
    scenario({'r1': 'H1'}, go)


def test_a_robot_that_did_not_pause_is_reported_and_still_stopped():
    async def go(sim):
        mid = sim.new(goto('P1'))
        assert await sim.until(driving(sim))
        sim.gw.fail = {'pause'}
        await sim.pause(mid)
        assert 'did not pause' in sim.said(mid) and sim.state(mid) == 'paused'
        assert await sim.until(lambda: sim.nav('r1') == 'canceled', limit=3)
    scenario({'r1': 'H1'}, go)


def test_cancelling_a_paused_mission_leaves_the_robot_paused():
    async def go(sim):
        mid = sim.new(goto('P1'))
        assert await sim.until(driving(sim))
        await sim.pause(mid)
        await sim.cancel(mid)
        assert await sim.until(lambda: 'stays paused' in sim.said(mid), limit=5)
        assert sim.paused('r1')
    scenario({'r1': 'H1'}, go)


# -- the log ------------------------------------------------------------------------------------

def test_log_lines_say_which_skill_lap_and_why():
    async def go(sim):
        siren, there = sound('siren', 'until_resolved'), goto('P1')
        watch = va(lane=[siren])
        rep = b('repeat', [there], times=2)
        mid = sim.new(watch, rep)
        assert await sim.until(driving(sim))
        now = sim.eng.summaries()[0]['skill']
        assert (now['type'], now['p']['pin_name'], now['lap']) == ('goto', 'P1', [1, 2])
        sim.anomaly('r1', 'a')
        assert await sim.until(lambda: 'Sound on' in sim.said(mid), limit=5)
        await sim.resume(mid, why=' False positive ')
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        log = {e['text']: e for e in sim.m(mid)['events']}
        flagged = next(e for t, e in log.items() if t.startswith('Request intervention'))
        retried = log['Retried by the operator: False positive']
        assert (flagged['block_id'], flagged['also']) == (watch['id'], [there['id']])
        assert (retried['block_id'], retried['also']) == (there['id'], [watch['id']])
        assert log['Sound on']['block_id'] == siren['id'] and retried['laps'] == [1]
        assert log['Lap 2 of 2']['block_id'] == rep['id'] and log['Lap 2 of 2']['laps'] == [2]
        assert log['Completed']['block_id'] is None and log['Created']['block_id'] is None
    scenario({'r1': 'H1'}, go)


def test_a_reason_for_cancelling_is_kept():
    async def go(sim):
        watch, there = va(), goto('P1')
        mid = sim.new(watch, there)
        assert await sim.until(driving(sim))
        sim.anomaly('r1', 'a')
        assert await sim.until(lambda: sim.state(mid) == 'paused', limit=5)
        await sim.ask(sim.eng.cancel(mid, why='Testing'))
        m = sim.m(mid)
        assert m['message'] == 'Cancelled by the operator: Testing'
        e = next(e for e in m['events'] if e['text'] == m['message'])
        assert e['block_id'] is None and e['also'] == [there['id'], watch['id']]
    scenario({'r1': 'H1'}, go)
