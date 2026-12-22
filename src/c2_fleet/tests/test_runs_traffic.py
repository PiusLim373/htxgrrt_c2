"""Run executor with traffic: parts, waiting, priority, idle robots, restart (several robots)."""

import asyncio
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from c2_fleet.config import Settings
from c2_fleet.graph_source import GraphSource
from c2_fleet.main import create_app
from c2_fleet.registry import RobotRegistry
from c2_fleet.runs import ROUTE_CHANGED, RunExecutor

from conftest import register
from test_runs import HASH, LogRecorder, status

MAP = 'cccccccc-0000-4000-8000-000000000003'
RES = 0.1


def pin(pid, x, y, ptype='simple'):
    return {'id': pid, 'type': ptype, 'map': MAP, 'x': x, 'y': y, 'yaw': 0, 'headingSet': False,
            'label': pid, 'order': 0}


PINS = [pin('H1', 1, 2, 'home'), pin('H2', 1, 4, 'home'), pin('H3', 1, 6, 'home'),
        pin('E', 4, 4), pin('K1', 9, 4), pin('K2', 14, 4), pin('T', 19, 4),
        pin('P1', 23, 2, 'action'), pin('P2', 23, 6, 'action'),
        pin('S1', 9, 6, 'staging'), pin('S2', 14, 2, 'staging')]
LINKS = ['H1|E', 'H2|E', 'H3|E', 'E|K1', 'K1|K2', 'K2|T', 'T|P1', 'T|P2', 'K1|S1', 'K2|S2']
XY = {p['id']: (p['x'], p['y']) for p in PINS}


def install_bay(db, maps_dir):
    Image.fromarray(np.full((80, 260), 254, dtype=np.uint8)).save(maps_dir / f'{MAP}.png')
    (maps_dir / f'{MAP}.yaml').write_text(
        f'image: {MAP}.png\nresolution: {RES}\norigin: [0, 0, 0]\nname: \'bay\'\n')
    db['graphs'].insert_one({'_id': 'g1', 'name': 'G', 'deletedAt': None, 'maps': [MAP],
                             'pins': PINS, 'links': LINKS, 'rotations': {}, 'alignments': {}})
    db['settings'].insert_one({'_id': 'active_graph', 'graph_id': 'g1'})


def is_hold(plan):
    return [w['name'] for w in plan['waypoints']] == ['here']


class Gateway:
    """Answers every command with success; records (robot_id, kind, args)."""

    def __init__(self):
        self.calls = []

    def start(self):
        pass

    def stop(self):
        pass

    def connected(self):
        return True

    async def request(self, robot_id, kind, args, timeout):
        self.calls.append((robot_id, kind, args))
        return {'success': True, 'message': f'{kind} ok'}

    def plans(self, robot_id):
        """Route parts sent (not the one-waypoint hold / clear plans where it stands)."""
        return [a for a in self.all_plans(robot_id) if not is_hold(a)]

    def holds(self, robot_id):
        return [a for a in self.all_plans(robot_id) if is_hold(a)]

    def all_plans(self, robot_id):
        return [a for r, k, a in self.calls if r == robot_id and k == 'navplan']

    def names(self, robot_id, n=-1):
        return [w['name'] for w in self.plans(robot_id)[n]['waypoints']]


class MultiRig:

    def __init__(self, db, maps_dir, robots=('r1', 'r2', 'r3')):
        install_bay(db, maps_dir)
        self.db = db
        self.now = [time.time()]
        self.registry = RobotRegistry(expected_hash=lambda: HASH)
        for k, rid in enumerate(robots):
            register(self.registry, rid, ip=f'10.0.0.{10 + k}')
        self.gw = Gateway()
        self.graphs = GraphSource(db, str(maps_dir))
        self.ex = self.executor()

    def executor(self):
        ex = RunExecutor(self.registry, self.gw, self.graphs, collection=self.db['runs'],
                         sleep=self._sleep, clock=lambda: self.now[0])
        self.registry.set_listeners(status=ex.on_status, connection=ex.on_connection)
        return ex

    async def _sleep(self, sec):
        await asyncio.sleep(0)

    def at(self, rid, where, age=0.0, **over):
        x, y = XY[where] if isinstance(where, str) else where
        self.registry.on_status(rid, status(map_id=MAP, x=x, y=y, **over), time.time() - age)

    def drive(self, rid, run, nav, plan_status, idx, where):
        self.at(rid, where, current_navplan_id=run['navplan_id'],
                current_navplan_status=plan_status, navigation_state=nav,
                navplan_waypoint_index=idx, navplan_waypoint_count=run['waypoint_count'])

    async def go(self, rid, target, priority=50, mode='through'):
        pv = await asyncio.to_thread(self.ex.plan, rid, target)
        return await self.ex.start(rid, target, mode, False, [s['id'] for s in pv[mode]['stops']],
                                   priority=priority)

    def run(self, rid):
        return self.ex.view_for(rid, self.now[0])


@pytest.fixture
def rig(mongo_db, tmp_path):
    return MultiRig(mongo_db, tmp_path)


def run_async(coro):
    return asyncio.run(coro)


def two_running(rig):
    """r1 sent whole (alone), r2 queued behind it at the exit."""
    rig.at('r1', 'H1')
    rig.at('r2', 'H2')

    async def scenario():
        await rig.ex.load()
        a = await rig.go('r1', 'P1')
        b = await rig.go('r2', 'P2')
        # r2's hold plan (it waits where it stands) goes out first
        await rig.ex.idle()
        assert [p['end_action'] for p in rig.gw.holds('r2')] == ['wait']
        return a, b
    return scenario


def test_single_robot_sends_whole_route(rig):
    rig.at('r1', 'H1')

    async def scenario():
        await rig.ex.load()
        run = await rig.go('r1', 'P1')
        assert run['state'] == 'executing'
        assert rig.gw.names('r1') == ['H1', 'E', 'K1', 'K2', 'T', 'P1']
    run_async(scenario())


def test_second_robot_waits_then_goes(rig):
    async def scenario():
        a, b = await two_running(rig)()
        assert b['state'] == 'waiting'
        assert b['wait']['text'] == 'Waiting for E (held by r1)'
        assert rig.gw.plans('r2') == []
        rig.drive('r1', a, 'navigating', 'executing', 3, (11.5, 4))
        rig.ex.traffic_tick()
        await rig.ex.idle()
        assert rig.gw.names('r2') == ['H2', 'E', 'K1']
        assert rig.run('r2')['state'] == 'executing'
    run_async(scenario())


def test_part_completed_sends_next_part_same_run(rig):
    async def scenario():
        a, b = await two_running(rig)()
        rig.drive('r1', a, 'navigating', 'executing', 3, (11.5, 4))
        rig.ex.traffic_tick()
        await rig.ex.idle()
        b = rig.run('r2')
        rig.drive('r1', a, 'navigating', 'executing', 5, (21, 3))
        rig.drive('r2', b, 'idle', 'completed', -1, 'K1')
        await rig.ex.idle()
        out = rig.run('r2')
        assert out['run_id'] == b['run_id'] and out['state'] == 'executing'
        assert rig.gw.names('r2') == ['K2', 'T', 'P2']
        assert out['stop_index'] == 3
        assert len(rig.db['runs'].find_one({'_id': b['run_id']})['navplan_ids']) == 2
    run_async(scenario())


def test_priority_in_api_and_view(rig):
    rig.at('r1', 'H1')
    app = create_app(Settings(), registry=rig.registry, gateway=rig.gw, executor=rig.ex)
    with TestClient(app) as client:
        stops = [s['id'] for s in client.post('/robots/r1/plan', json={'target_pin_id': 'P1'})
                 .json()['through']['stops']]
        body = {'target_pin_id': 'P1', 'mode': 'through', 'photos': False, 'expect_stops': stops}
        assert client.post('/robots/r1/runs', json={**body, 'priority': 101}).status_code == 400
        r = client.post('/robots/r1/runs', json={**body, 'priority': 80})
        assert r.status_code == 201, r.text
        assert r.json()['priority'] == 80
        with client.websocket_connect('/ws') as ws:
            msg = ws.receive_json()
        held = {h['key']: h for h in msg['traffic']['held']}
        assert held['p:E']['robot_id'] == 'r1' and held['p:E']['pins'] == ['E']
        assert held['l:E|K1']['pins'] == ['E', 'K1']


def test_idle_robot_moved_with_event(rig):
    rig.at('r1', 'E')
    rig.at('r2', 'K1')

    async def scenario():
        await rig.ex.load()
        a = await rig.go('r1', 'P1')
        assert a['state'] == 'waiting'
        assert a['wait']['text'] == 'Waiting for K1 (held by r2, idle)'
        rig.ex.traffic_tick()
        await rig.ex.idle()
        moved = rig.run('r2')
        assert moved['origin'] == 'traffic' and moved['target']['name'] == 'S1'
        assert any(e['message'] == 'Moved by C2 to S1: making way for r1'
                   for e in moved['events'])
        assert rig.gw.names('r2') == ['K1', 'S1']
    run_async(scenario())


def test_cancel_waiting_run(rig):
    async def scenario():
        _, b = await two_running(rig)()
        out = await rig.ex.cancel('r2')
        assert out['success'] is True
        assert rig.ex.get_run(b['run_id'])['state'] == 'cancelled'
        rig.ex.traffic_tick()
        await rig.ex.idle()
        assert rig.gw.plans('r2') == []
    run_async(scenario())


def test_offline_robot_keeps_its_bookings(rig):
    async def scenario():
        a, b = await two_running(rig)()
        rig.at('r1', 'E', age=10.0, current_navplan_id=a['navplan_id'],
               current_navplan_status='executing', navigation_state='navigating',
               navplan_waypoint_index=1, navplan_waypoint_count=6)
        rig.ex.traffic_tick()
        await rig.ex.idle()
        assert rig.run('r1')['state'] == 'executing'
        assert rig.run('r2')['state'] == 'waiting'
        assert rig.gw.plans('r2') == []
    run_async(scenario())


def test_graph_changed_under_a_waiting_run(rig):
    async def scenario():
        _, b = await two_running(rig)()
        rig.db['graphs'].update_one({'_id': 'g1'},
                                    {'$set': {'pins': [p for p in PINS if p['id'] != 'P2']}})
        rig.ex.traffic_tick()
        await rig.ex.idle()
        out = rig.ex.get_run(b['run_id'])
        assert out['state'] == 'errored' and out['message'] == ROUTE_CHANGED
    run_async(scenario())


def test_restart_resumes_waiting_run(rig):
    async def first():
        return await two_running(rig)()
    _, b = run_async(first())

    async def second():
        ex = rig.executor()
        await ex.load()
        assert ex.view_for('r2', rig.now[0])['state'] == 'waiting'
        assert ex.view_for('r2', rig.now[0])['run_id'] == b['run_id']
    run_async(second())


def test_long_wait_warns_once(rig):
    rec = LogRecorder()
    rig.ex.event_log = rec

    async def scenario():
        await two_running(rig)()
        rig.now[0] += 31
        rig.ex.traffic_tick()
        rig.ex.traffic_tick()
        await rig.ex.idle()
    run_async(scenario())
    warned = [e for e in rec.entries if e[0] == 'warning' and 'Waiting for' in e[2]]
    assert len(warned) == 1


def test_offline_robot_waiting_run_not_acted_on(rig):
    async def scenario():
        a, b = await two_running(rig)()
        rig.drive('r1', a, 'navigating', 'executing', 3, (11.5, 4))
        rig.at('r2', 'H2', age=10.0)
        rig.ex.traffic_tick()
        await rig.ex.idle()
        assert rig.gw.plans('r2') == []
        assert rig.run('r2')['state'] == 'waiting'
    run_async(scenario())


def test_no_traffic_until_robots_report_after_restart(rig):
    async def first():
        return await two_running(rig)()
    a, _ = run_async(first())

    async def second():
        rig.ex = ex = RunExecutor(rig.registry, rig.gw, rig.graphs, collection=rig.db['runs'],
                                  sleep=rig._sleep, clock=lambda: rig.now[0], startup_grace=3.0)
        rig.registry.set_listeners(status=ex.on_status, connection=ex.on_connection)
        await ex.load()
        rig.drive('r1', a, 'navigating', 'executing', 3, (11.5, 4))
        rig.at('r2', 'H2')
        ex.traffic_tick()
        await ex.idle()
        assert rig.gw.plans('r2') == []
        rig.now[0] += 3.1
        ex.traffic_tick()
        await ex.idle()
        assert rig.gw.names('r2') == ['H2', 'E', 'K1']
    run_async(second())
