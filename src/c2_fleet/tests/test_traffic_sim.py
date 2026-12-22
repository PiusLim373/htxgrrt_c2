"""Traffic end to end in one process: c2_fleet's executor driving c2_mock robots (their motion
model), stepped in simulated time. No network, no Mongo."""

import asyncio
import itertools
import math
import time

import numpy as np
import pytest

from c2_fleet.geometry import clearance_from_free
from c2_fleet.registry import RobotRegistry
from c2_fleet.runs import RunExecutor

from conftest import register

mock = pytest.importorskip('c2_mock.robot')

MAP = 'dddddddd-0000-4000-8000-000000000004'
HASH = 'h1'
STEP = 0.2
TICK_EVERY = 0.5
NEAR_M = 0.5


def pin(pid, x, y, ptype='simple'):
    return {'id': pid, 'type': ptype, 'map': MAP, 'x': x, 'y': y, 'yaw': 0, 'headingSet': False,
            'label': pid, 'order': 0}


# A charger bay with one exit E, a corridor to a junction T, three POIs past it, and Staging
# pockets off the corridor.
PINS = [pin('H1', 1, 2, 'home'), pin('H2', 1, 4, 'home'), pin('H3', 1, 6, 'home'),
        pin('E', 4, 4), pin('K1', 9, 4), pin('K2', 14, 4), pin('T', 19, 4),
        pin('P1', 23, 2, 'action'), pin('P2', 23, 6, 'action'), pin('P3', 23, 4, 'action'),
        pin('S1', 9, 6, 'staging'), pin('S2', 14, 2, 'staging')]
LINKS = ['H1|E', 'H2|E', 'H3|E', 'E|K1', 'K1|K2', 'K2|T', 'T|P1', 'T|P2', 'T|P3', 'K1|S1',
         'K2|S2']
XY = {p['id']: (p['x'], p['y']) for p in PINS}


class Graphs:
    """GraphSource stand-in: one open map."""

    def __init__(self, pins=PINS, links=LINKS):
        self.graph = {'graph_id': 'g1', 'name': 'G', 'maps': [MAP], 'pins': pins,
                      'links': links, 'rotations': {}, 'alignments': {}}
        free = np.ones((80, 260), dtype=bool)
        info = {'map_id': MAP, 'name': 'bay', 'resolution': 0.1, 'origin': {'x': 0, 'y': 0},
                'width': 260, 'height': 80}
        self.grid = {'grid': clearance_from_free(free), 'info': info}

    def active_graph(self):
        return self.graph

    def grid_for(self, map_id):
        return self.grid if map_id == MAP else None

    def map_label(self, map_id):
        return 'bay'


class SimGateway:
    """Commands go straight to the mock robots, as c2_mock's link does."""

    def __init__(self, robots):
        self.robots = robots
        self.calls = []    # (robot_id, kind, args)
        self.gate = None   # an asyncio.Event navplans wait on, to hold replies back

    def start(self):
        pass

    def stop(self):
        pass

    def navplans(self, robot_id):
        return [a for rid, k, a in self.calls if rid == robot_id and k == 'navplan']

    async def request(self, robot_id, kind, args, timeout):
        r = self.robots[robot_id]
        self.calls.append((robot_id, kind, args))
        if kind == 'navplan':
            if self.gate is not None:
                await self.gate.wait()
            ok, msg = r.navplan(args['navplan_id'], args['waypoints'], args.get('end_action', ''))
        elif kind == 'station_release':
            ok, msg = r.station_release()
        elif kind == 'pause':
            ok, msg = r.pause(args['paused'])
        elif kind == 'cancel':
            ok, msg = r.cancel()
        else:
            ok, msg = False, f'{kind} not simulated'
        return {'success': ok, 'message': msg}


class Sim:

    def __init__(self, starts, graphs=None):
        self.t = 0.0
        self.robots = {}
        self.registry = RobotRegistry(expected_hash=lambda: HASH)
        for k, (rid, where) in enumerate(starts.items()):
            register(self.registry, rid, ip=f'10.0.0.{10 + k}')
            r = mock.Robot(mock.Config(rid))
            r.handshake_ok([MAP], HASH)
            x, y = XY[where]
            fut = r.relocalize(MAP, x, y, 0.0)
            while not fut.done():
                r.tick(STEP)
            r.pause(False)
            self.robots[rid] = r
        self.gw = SimGateway(self.robots)
        self.ex = RunExecutor(self.registry, self.gw, graphs or Graphs(),
                              clock=lambda: self.t, sleep=self._sleep)
        self.registry.set_listeners(status=self.ex.on_status, connection=self.ex.on_connection)
        self.closest = math.inf
        self.seen = {rid: set() for rid in starts}
        self.final = {}   # run_id -> end state (without Mongo only a robot's last run is kept)
        self.tracked = []

    async def _sleep(self, sec):
        self.feed()
        await asyncio.sleep(0)

    def feed(self):
        for rid, r in self.robots.items():
            self.registry.on_status(rid, r.status(self.t), time.time())

    def pose(self, rid):
        p = self.robots[rid].status(self.t)['pose']['position']
        return p['x'], p['y']

    async def go(self, rid, target, priority=50, mode='through'):
        if self.ex._loop is None:
            await self.ex.load()
        self.feed()
        pv = await asyncio.to_thread(self.ex.plan, rid, target)
        run = await self.ex.start(rid, target, mode, False,
                                  [s['id'] for s in pv[mode]['stops']], priority=priority)
        self.tracked.append(run['run_id'])
        return run

    async def run_until(self, done, limit=600.0):
        """Step until done() or `limit` simulated seconds; track the closest approach."""
        next_tick = 0.0
        while self.t < limit:
            for r in self.robots.values():
                r.tick(STEP)
            self.t += STEP
            self.feed()
            if self.t >= next_tick:
                self.ex.traffic_tick()
                next_tick = self.t + TICK_EVERY
            for _ in range(3):
                await asyncio.sleep(0)
            for run_id in self.tracked:
                r = self.ex.get_run(run_id)
                if r and r['ended_at'] is not None:
                    self.final.setdefault(run_id, r['state'])
            for a, b in itertools.combinations(self.robots, 2):
                (ax, ay), (bx, by) = self.pose(a), self.pose(b)
                self.closest = min(self.closest, math.hypot(ax - bx, ay - by))
            for rid in self.robots:
                x, y = self.pose(rid)
                for p in PINS:
                    if math.hypot(p['x'] - x, p['y'] - y) < 0.3:
                        self.seen[rid].add(p['id'])
            if done():
                return True
        return False

    def ended(self, run):
        return self.final.get(run['run_id'])


def run_async(coro):
    return asyncio.run(coro)


def test_three_chargers_to_pois():
    sim = Sim({'r1': 'H1', 'r2': 'H2', 'r3': 'H3'})

    async def scenario():
        runs = [await sim.go('r1', 'P1'), await sim.go('r2', 'P2'), await sim.go('r3', 'P3')]
        assert await sim.run_until(lambda: all(sim.ended(r) for r in runs))
        assert [sim.ended(r) for r in runs] == ['completed'] * 3
    run_async(scenario())
    assert sim.closest > NEAR_M


def test_head_on_yields_to_staging():
    sim = Sim({'r1': 'T', 'r2': 'E'})

    async def scenario():
        a = await sim.go('r1', 'H1', priority=60)
        b = await sim.go('r2', 'P2')
        assert await sim.run_until(lambda: sim.ended(a) and sim.ended(b))
        assert (sim.ended(a), sim.ended(b)) == ('completed', 'completed')
    run_async(scenario())
    assert sim.closest > NEAR_M
    assert sim.seen['r1'] & {'S1', 'S2'} or sim.seen['r2'] & {'S1', 'S2'}


def test_same_destination_queues():
    sim = Sim({'r1': 'H1', 'r3': 'H3'})

    async def scenario():
        a = await sim.go('r1', 'P1')
        b = await sim.go('r3', 'P1')
        assert await sim.run_until(lambda: sim.ended(a))
        # r1 stays at its station until released; then C2 moves it off for r3
        assert not await sim.run_until(lambda: sim.ended(b), limit=sim.t + 20)
        assert sim.robots['r1'].station_release()[0]
        assert await sim.run_until(lambda: sim.ended(b))
        assert (sim.ended(a), sim.ended(b)) == ('completed', 'completed')
        x, y = sim.pose('r3')
        assert math.hypot(x - XY['P1'][0], y - XY['P1'][1]) < 0.3
    run_async(scenario())
    assert sim.closest > NEAR_M


def test_priority_overtakes_queue():
    sim = Sim({'r1': 'H1', 'r2': 'H2', 'r3': 'H3'})
    order = []

    async def scenario():
        a = await sim.go('r1', 'P1')
        b = await sim.go('r2', 'P2')
        c = await sim.go('r3', 'P3', priority=90)
        runs = {'r2': b, 'r3': c}

        def done():
            for rid, r in runs.items():
                if rid not in order and sim.ex.get_run(r['run_id'])['navplan_id']:
                    order.append(rid)
            return all(sim.ended(r) for r in (a, b, c))
        assert await sim.run_until(done)
    run_async(scenario())
    assert order == ['r3', 'r2']


def test_go_to_through_booked_link_waits():
    sim = Sim({'r1': 'H1', 'r2': 'H2'})

    async def scenario():
        a = await sim.go('r1', 'P1')
        b = await sim.go('r2', 'P2', mode='to')
        assert b['state'] == 'waiting'
        assert await sim.run_until(lambda: sim.ended(a) and sim.ended(b))
        assert (sim.ended(a), sim.ended(b)) == ('completed', 'completed')
    run_async(scenario())
    assert sim.closest > NEAR_M
