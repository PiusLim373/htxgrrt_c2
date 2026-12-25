"""Run executor: send, track, recover, photos, cancel, restart (fake robot link, real Mongo)."""

import asyncio
import json
import math
import time
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from c2_fleet.commands import MAPS_OUT_OF_DATE
from c2_fleet.config import Settings
from c2_fleet.graph_source import GraphSource
from c2_fleet.main import create_app
from c2_fleet.registry import RobotRegistry
from c2_fleet.runs import NOT_READY_AFTER, RESTARTED, ROUTE_CHANGED, RunExecutor, RunRefused

from conftest import register

FIX = Path(__file__).parent / 'fixtures' / 'planner'
MAP_A = 'aaaaaaaa-0000-4000-8000-000000000001'
MAP_B = 'bbbbbbbb-0000-4000-8000-000000000002'
HASH = 'h1'
ROBOT = 'go2_01'


def install(db, maps_dir, name):
    """A planner fixture as C2 stores it: map png/yaml files plus the active graph in Mongo."""
    fx = json.loads((FIX / f'{name}.in.json').read_text())
    for map_id, m in fx['maps'].items():
        px = np.array([[254 if c == '.' else 0 for c in row] for row in m['rows']], dtype=np.uint8)
        Image.fromarray(px).save(maps_dir / f'{map_id}.png')
        (maps_dir / f'{map_id}.yaml').write_text(
            f'image: {map_id}.png\nresolution: {m["resolution"]}\n'
            f'origin: [{m["origin"][0]}, {m["origin"][1]}, 0]\nname: \'{m["name"]}\'\n')
    db['graphs'].insert_one({'_id': 'g1', 'name': 'G', 'deletedAt': None, **fx['graph']})
    db['settings'].insert_one({'_id': 'active_graph', 'graph_id': 'g1'})
    return fx


def status(map_id=MAP_A, x=1.3, y=1.1, yaw=0.0, **over):
    s = {'c2_status': 'connected', 'graph_maps_hash': HASH, 'localization_status': 'localized',
         'robot_mode': 'balance_stand', 'walking_enabled': True, 'is_paused': False,
         'navigation_state': 'idle',
         'current_map_id': map_id,
         'pose': {'position': {'x': x, 'y': y, 'z': 0},
                  'orientation': {'x': 0, 'y': 0, 'z': math.sin(yaw / 2), 'w': math.cos(yaw / 2)}},
         'current_navplan_id': 0, 'current_navplan_status': '', 'navplan_waypoint_index': -1,
         'navplan_waypoint_count': 0}
    s.update(over)
    # None = the robot does not publish that field
    return {k: v for k, v in s.items() if v is not None}


class FakeGateway:
    """Answers each command from a per-kind script (reply dict, exception or async callable)."""

    def __init__(self):
        self.calls = []
        self.script = {}

    def start(self):
        pass

    def stop(self):
        pass

    def connected(self):
        return True

    async def request(self, robot_id, kind, args, timeout):
        self.calls.append((kind, args))
        queue = self.script.get(kind)
        r = queue.pop(0) if queue else {'success': True, 'message': f'{kind} ok'}
        if callable(r):
            r = await r(args)
        if isinstance(r, Exception):
            raise r
        return r

    def sent(self, kind):
        return [a for k, a in self.calls if k == kind]


class Rig:

    def __init__(self, db, maps_dir, fixture='two_maps_rotation', cameras=()):
        self.fx = install(db, maps_dir, fixture)
        self.db = db
        self.registry = RobotRegistry(expected_hash=lambda: HASH)
        register(self.registry, ROBOT)
        if cameras:
            self.registry.handshake(ROBOT, {}, '10.0.0.5', 3001, 9090, 1.0, cameras=cameras)
        self.gw = FakeGateway()
        self.delays = []
        self.graphs = GraphSource(db, str(maps_dir))
        self.ex = self.executor()
        self.status()

    def executor(self):
        ex = RunExecutor(self.registry, self.gw, self.graphs, collection=self.db['runs'],
                         sleep=self._sleep)
        self.registry.set_listeners(status=ex.on_status, connection=ex.on_connection)
        return ex

    async def _sleep(self, sec):
        self.delays.append(sec)
        await asyncio.sleep(0)

    def status(self, **over):
        self.registry.on_status(ROBOT, status(**over), time.time())

    def drive(self, run, nav, plan_status, idx=0, **over):
        """A status of the robot driving `run`'s current navplan."""
        self.status(current_navplan_id=run['navplan_id'], current_navplan_status=plan_status,
                    navigation_state=nav, navplan_waypoint_index=idx,
                    navplan_waypoint_count=run['waypoint_count'], **over)

    async def go(self, target='p2', mode='through', photos=False):
        pv = await asyncio.to_thread(self.ex.plan, ROBOT, target)
        return await self.ex.start(ROBOT, target, mode, photos, [s['id'] for s in pv[mode]['stops']])

    def run(self, run_id):
        return self.ex.get_run(run_id)


@pytest.fixture
def rig(mongo_db, tmp_path):
    return Rig(mongo_db, tmp_path)


def run_async(coro):
    return asyncio.run(coro)


# -- planning and refusals ----------------------------------------------------------------

def test_plan_preview_both_modes(rig):
    pv = rig.ex.plan(ROBOT, 'p2')
    assert [s['id'] for s in pv['through']['stops']] == ['home', 's1', 'sw_a1', 'sw_b1', 'p2']
    assert [s['id'] for s in pv['to']['stops']] == ['sw_a1', 'sw_b1', 'p2']
    assert pv['robot_at'] == {'map': MAP_A, 'x': 1.3, 'y': 1.1}

    app = create_app(Settings(), registry=rig.registry, gateway=rig.gw, executor=rig.ex)
    with TestClient(app) as client:
        r = client.post(f'/robots/{ROBOT}/plan', json={'target_pin_id': 'p2'})
        assert r.status_code == 200
        assert [s['id'] for s in r.json()['to']['stops']] == ['sw_a1', 'sw_b1', 'p2']
        rig.status(graph_maps_hash='old')
        r = client.post(f'/robots/{ROBOT}/plan', json={'target_pin_id': 'p2'})
        assert r.status_code == 409
        assert r.json()['detail'] == MAPS_OUT_OF_DATE


@pytest.mark.parametrize('over, args, reason', [
    ({'graph_maps_hash': 'old'}, {}, MAPS_OUT_OF_DATE),
    ({'localization_status': 'pending'}, {}, 'The robot is not localized. Relocalize it first.'),
    ({'robot_mode': 'damping', 'walking_enabled': False}, {},
     'The robot is not in walking mode (damping): make it WALK from the robot UI.'),
    ({'robot_mode': 'joint_lock', 'walking_enabled': False}, {},
     'The robot is not in walking mode (joint_lock): make it WALK from the robot UI.'),
    ({'robot_mode': '', 'walking_enabled': False}, {},
     'The robot is not in walking mode (no robot state): make it WALK from the robot UI.'),
    # Robots that publish no walking_enabled keep the old rule
    ({'robot_mode': 'damping', 'walking_enabled': None}, {},
     'The robot is lying limp (damping): stand it up first.'),
    ({'is_paused': True}, {}, 'The robot is paused: unpause it first.'),
    ({}, {'expect_stops': ['sw_a1', 'p2']}, ROUTE_CHANGED),
    ({}, {'target': 's1'}, 'Simple waypoint 1 is a Simple Waypoint: the robot only passes '
                           'through those. Pick a Point of Interest or Home.'),
    ({}, {'photos': True}, 'This robot has no cameras.'),
])
def test_start_refusals(rig, over, args, reason):
    rig.status(**over)

    async def scenario():
        await rig.ex.load()
        target = args.get('target', 'p2')
        stops = args.get('expect_stops', ['home', 's1', 'sw_a1', 'sw_b1', 'p2'])
        with pytest.raises(RunRefused) as err:
            await rig.ex.start(ROBOT, target, 'through', args.get('photos', False), stops)
        return str(err.value)
    assert run_async(scenario()) == reason
    assert rig.gw.sent('navplan') == []


def test_start_without_walking_enabled_uses_the_old_rule(rig):
    rig.status(walking_enabled=None, robot_mode='joint_lock')

    async def scenario():
        await rig.ex.load()
        return await rig.go()
    assert run_async(scenario())['state'] == 'executing'


def test_start_refusals_photos_need_a_route_poi(mongo_db, tmp_path):
    rig = Rig(mongo_db, tmp_path, cameras=['front'])

    async def scenario():
        await rig.ex.load()
        with pytest.raises(RunRefused) as err:
            await rig.ex.start(ROBOT, 'home', 'to', True, ['home'])
        return str(err.value)
    rig.status(x=4.0, y=2.5)
    assert run_async(scenario()) == \
        'Home is not a route Point of Interest: photos are taken only at those.'


def test_start_refusals_one_run_at_a_time_and_no_graph(rig):
    async def scenario():
        await rig.ex.load()
        await rig.go()
        with pytest.raises(RunRefused) as err:
            await rig.go()
        assert str(err.value) == 'The robot already has a route running: cancel it first.'
    run_async(scenario())
    rig.db['settings'].delete_many({})

    async def no_graph():
        ex = rig.executor()
        await ex.load()
        with pytest.raises(RunRefused) as err:
            ex.plan(ROBOT, 'p2')
        assert str(err.value) == 'no active graph'
    run_async(no_graph())


# -- lifecycle ------------------------------------------------------------------------------

def test_completed_run(rig):
    async def scenario():
        await rig.ex.load()
        pv = await asyncio.to_thread(rig.ex.plan, ROBOT, 'p2')
        run = await rig.go()
        assert run['state'] == 'executing'
        assert run['target'] == {'pin_id': 'p2', 'name': 'POI1'}
        sent = rig.gw.sent('navplan')
        assert len(sent) == 1
        assert sent[0]['navplan_id'] == run['navplan_id']
        assert sent[0]['waypoints'] == pv['through']['waypoints']
        rig.drive(run, 'navigating', 'executing', idx=2)
        assert rig.run(run['run_id'])['waypoint_index'] == 2
        rig.drive(run, 'idle', 'completed', idx=-1)
        await rig.ex.idle()
        done = rig.run(run['run_id'])
        assert done['state'] == 'completed'
        assert done['ended_at'] is not None
        assert rig.db['runs'].find_one({'_id': run['run_id']})['state'] == 'completed'
        assert rig.ex.view_for(ROBOT, done['ended_at'] + 1)['run_id'] == run['run_id']
        assert rig.ex.view_for(ROBOT, done['ended_at'] + 61) is None
    run_async(scenario())


def test_completed_with_photos(mongo_db, tmp_path):
    rig = Rig(mongo_db, tmp_path, cameras=['front'])
    rig.gw.script['photos'] = [{'success': True, 'message': '1 photo saved', 'count': 1}]

    async def scenario():
        await rig.ex.load()
        run = await rig.go(photos=True)
        rig.drive(run, 'idle', 'completed', idx=-1)
        await rig.ex.idle()
        done = rig.run(run['run_id'])
        assert done['state'] == 'completed'
        assert done['photo'] == {'state': 'done', 'count': 1, 'message': '1 photo saved'}
        assert rig.gw.sent('photos')[0]['upload_path'].startswith('/api/fleet/photos/')
    run_async(scenario())


def test_photo_failure_still_completes(mongo_db, tmp_path):
    rig = Rig(mongo_db, tmp_path, cameras=['front'])
    rig.gw.script['photos'] = [{'success': False, 'message': 'no frame from front'}]

    async def scenario():
        await rig.ex.load()
        run = await rig.go(photos=True)
        rig.drive(run, 'idle', 'completed', idx=-1)
        await rig.ex.idle()
        done = rig.run(run['run_id'])
        assert done['state'] == 'completed'
        assert done['photo']['state'] == 'failed'
        assert done['photo']['message'] == 'no frame from front'
    run_async(scenario())


def test_rejected_by_robot(rig):
    rig.gw.script['navplan'] = [{'success': False, 'message': 'busy'}]

    async def scenario():
        await rig.ex.load()
        run = await rig.go()
        assert run['state'] == 'rejected'
        assert 'busy' in run['message']
        assert rig.ex.view_for(ROBOT, time.time())['state'] == 'rejected'
        await rig.go()   # a rejected run is over: the next one may start
    run_async(scenario())


def test_robot_status_rejected_ends_rejected(rig):
    async def scenario():
        await rig.ex.load()
        run = await rig.go()
        rig.drive(run, 'idle', 'rejected', idx=-1)
        await rig.ex.idle()
        assert rig.run(run['run_id'])['state'] == 'rejected'
    run_async(scenario())


def switch_fails(rig, run, **after):
    """The robot drives to the switch on map A, starts switching, then errors on map B."""
    rig.drive(run, 'navigating', 'executing', idx=2, x=7.0, y=2.5, yaw=0.3)
    rig.drive(run, 'map_switching', 'executing', idx=3, x=7.0, y=2.5, yaw=0.3)
    over = {'map_id': MAP_B, 'x': 1.4, 'y': 2.2, 'yaw': 1.0, **after}
    rig.drive(run, 'idle', 'errored', idx=-1, **over)


def test_errored_after_switch_recovers_and_resends(rig):
    async def scenario():
        await rig.ex.load()
        run = await rig.go()
        first_id = run['navplan_id']
        switch_fails(rig, run)
        await rig.ex.idle()
        reloc = rig.gw.sent('relocalize')
        assert len(reloc) == 1
        assert reloc[0]['map_id'] == MAP_B
        assert reloc[0]['x'] == pytest.approx(1.0)
        assert reloc[0]['y'] == pytest.approx(2.5)
        assert reloc[0]['yaw'] == pytest.approx(1.9)     # stopped on the pin: its partner's heading
        resent = rig.gw.sent('navplan')[1]
        assert [w['name'] for w in resent['waypoints']] == ['POI1']
        assert resent['waypoints'][0]['map_id'] == MAP_B
        now = rig.run(run['run_id'])
        assert now['state'] == 'executing'
        assert now['navplan_id'] == resent['navplan_id'] != first_id
        assert rig.db['runs'].find_one({'_id': run['run_id']})['navplan_ids'] == \
            [first_id, resent['navplan_id']]
        assert rig.delays[:2] == [0.3, 1.5]
        rig.drive(now, 'idle', 'completed', idx=-1, map_id=MAP_B)
        await rig.ex.idle()
        assert rig.run(run['run_id'])['state'] == 'completed'
    run_async(scenario())


def test_events_name_every_pose_sent(rig):
    rig.gw.script['relocalize'] = [{'success': False, 'message': 'no fix'}] * 2

    async def scenario():
        await rig.ex.load()
        run = await rig.go()
        switch_fails(rig, run)
        await rig.ex.idle()
        said = [e['message'] for e in rig.run(run['run_id'])['events']]
        name = rig.graphs.map_label(MAP_B)
        assert f'Switching to {name} at (1.00, 2.50), 109°' in said
        assert f'Relocalizing on {name} at (1.00, 2.50), 109°, where the robot stopped, try 1/3' \
            in said
        assert f'Relocalizing on {name} at (1.40, 2.20), 57°, the robot\'s own estimate, ' \
               'try 2/3' in said
    run_async(scenario())


def test_every_switch_of_a_route_is_named_once(rig):
    async def scenario():
        await rig.ex.load()
        run = await rig.go()
        rig.drive(run, 'map_switching', 'executing', idx=2)
        rig.drive(run, 'map_switching', 'executing', idx=2)
        rig.drive(run, 'navigating', 'executing', idx=3, map_id=MAP_B)
        said = [e['message'] for e in rig.run(run['run_id'])['events']]
        assert sum(m.startswith('Switching to') for m in said) == 1
        rig.drive(run, 'map_switching', 'executing', idx=2)
        said = [e['message'] for e in rig.run(run['run_id'])['events']]
        assert sum(m.startswith('Switching to') for m in said) == 2
    run_async(scenario())


def test_recovery_gives_up_after_three_tries(rig):
    rig.gw.script['relocalize'] = [{'success': False, 'message': 'did not converge'}] * 3

    async def scenario():
        await rig.ex.load()
        run = await rig.go()
        switch_fails(rig, run)
        await rig.ex.idle()
        poses = [(a['x'], a['y']) for a in rig.gw.sent('relocalize')]
        assert len(poses) == 3
        assert poses[0] == pytest.approx((1.0, 2.5))      # carried across the pair
        assert poses[1] == pytest.approx((1.4, 2.2))      # the robot's own estimate
        assert poses[2] == pytest.approx((1.0, 2.5))
        done = rig.run(run['run_id'])
        assert done['state'] == 'errored'
        assert '3/3' in done['message'] and 'did not converge' in done['message']
        assert rig.delays == [0.3, 1.2, 1.2]
        assert len(rig.gw.sent('navplan')) == 1
    run_async(scenario())


def test_recovery_stops_when_the_robot_left_walking_mode(rig):
    async def relocalized(_args):
        rig.status(map_id=MAP_B, x=1.0, y=2.5, robot_mode='joint_lock', walking_enabled=False)
        return {'success': True, 'message': 'ok'}
    rig.gw.script['relocalize'] = [relocalized]

    async def scenario():
        await rig.ex.load()
        run = await rig.go()
        switch_fails(rig, run)
        await rig.ex.idle()
        done = rig.run(run['run_id'])
        assert done['state'] == 'errored'
        assert done['message'] == NOT_READY_AFTER
        assert len(rig.gw.sent('navplan')) == 1
    run_async(scenario())


def test_recovery_blocked_when_maps_out_of_date(rig):
    async def scenario():
        await rig.ex.load()
        run = await rig.go()
        rig.drive(run, 'navigating', 'executing', idx=1, graph_maps_hash='old')
        assert rig.run(run['run_id'])['state'] == 'executing'    # not aborted
        switch_fails(rig, run, graph_maps_hash='old')
        await rig.ex.idle()
        done = rig.run(run['run_id'])
        assert done['state'] == 'errored'
        assert done['message'] == MAPS_OUT_OF_DATE
        assert rig.gw.sent('relocalize') == []
    run_async(scenario())


def held(event, reply):
    async def answer(_args):
        await event.wait()
        return reply
    return answer


def test_cancel_during_recovery_ends_cancelled(rig):
    async def scenario():
        await rig.ex.load()
        release = asyncio.Event()
        rig.gw.script['relocalize'] = [held(release, {'success': True, 'message': 'ok'})]
        run = await rig.go()
        switch_fails(rig, run)
        while not rig.gw.sent('relocalize'):
            await asyncio.sleep(0)
        assert rig.run(run['run_id'])['state'] == 'recovering'
        out = await rig.ex.cancel(ROBOT)
        assert out['success'] is True
        assert rig.run(run['run_id'])['state'] == 'cancelled'
        release.set()
        await rig.ex.idle()
        assert rig.run(run['run_id'])['state'] == 'cancelled'
        assert len(rig.gw.sent('navplan')) == 1      # the rest was never sent
        assert len(rig.gw.sent('cancel')) == 1
    run_async(scenario())


def test_cancel_when_robot_says_nothing_running(mongo_db, tmp_path):
    rig = Rig(mongo_db, tmp_path, cameras=['front'])

    async def scenario():
        await rig.ex.load()
        release = asyncio.Event()
        rig.gw.script['photos'] = [held(release, {'success': True, 'message': 'saved', 'count': 1})]
        rig.gw.script['cancel'] = [{'success': False, 'message': 'no goal to cancel'}]
        run = await rig.go(photos=True)
        rig.drive(run, 'idle', 'completed', idx=-1)
        while not rig.gw.sent('photos'):
            await asyncio.sleep(0)
        assert rig.run(run['run_id'])['state'] == 'photos'
        await rig.ex.cancel(ROBOT)
        assert rig.run(run['run_id'])['state'] == 'cancelled'
        release.set()
        await rig.ex.idle()
        assert rig.run(run['run_id'])['state'] == 'cancelled'
    run_async(scenario())


def test_cancel_executing_waits_for_the_robot(rig):
    async def scenario():
        await rig.ex.load()
        rig.gw.script['cancel'] = [{'success': False, 'message': 'busy'},
                                   {'success': True, 'message': 'cancelled'}]
        run = await rig.go()
        await rig.ex.cancel(ROBOT)
        assert rig.run(run['run_id'])['state'] == 'executing'
        rig.drive(run, 'idle', 'cancelled', idx=-1)
        await rig.ex.idle()
        assert rig.run(run['run_id'])['state'] == 'cancelled'
        run = await rig.go()
        await rig.ex.cancel(ROBOT)
        assert rig.run(run['run_id'])['state'] == 'cancelled'
    run_async(scenario())


def test_cancel_while_sending_cancels_a_late_accept(rig):
    async def scenario():
        await rig.ex.load()
        release = asyncio.Event()
        rig.gw.script['navplan'] = [held(release, {'success': True, 'message': 'accepted'})]
        task = asyncio.create_task(rig.go())
        while not rig.gw.sent('navplan'):
            await asyncio.sleep(0)
        await rig.ex.cancel(ROBOT)
        release.set()
        run = await task
        assert run['state'] == 'cancelled'
        assert len(rig.gw.sent('cancel')) == 2     # once by the operator, once after the accept
    run_async(scenario())


def test_restart_resumes_executing_and_fails_recovering(rig):
    async def first():
        await rig.ex.load()
        return await rig.go()
    run = run_async(first())
    stuck = {**rig.db['runs'].find_one({'_id': run['run_id']}), '_id': 'r_old',
             'run_id': 'r_old', 'robot_id': 'go2_02', 'state': 'recovering'}
    rig.db['runs'].insert_one(stuck)

    async def second():
        ex = rig.executor()
        await ex.load()
        assert ex.get_run('r_old')['state'] == 'errored'
        assert ex.get_run('r_old')['message'] == RESTARTED
        assert ex.view_for(ROBOT, time.time())['state'] == 'executing'
        rig.drive(run, 'idle', 'completed', idx=-1)
        await ex.idle()
        assert ex.get_run(run['run_id'])['state'] == 'completed'
        assert {r['run_id'] for r in ex.list_runs(limit=5)} == {run['run_id'], 'r_old'}
    run_async(second())


def test_ws_view_carries_run(rig):
    app = create_app(Settings(), registry=rig.registry, gateway=rig.gw, executor=rig.ex)
    with TestClient(app) as client:
        with client.websocket_connect('/ws') as ws:
            assert ws.receive_json()['robots'][0]['run'] is None
        stops = [s['id'] for s in
                 client.post(f'/robots/{ROBOT}/plan', json={'target_pin_id': 'p2'}).json()
                 ['through']['stops']]
        r = client.post(f'/robots/{ROBOT}/runs', json={
            'target_pin_id': 'p2', 'mode': 'through', 'photos': False, 'expect_stops': stops})
        assert r.status_code == 201, r.text
        run_id = r.json()['run_id']
        with client.websocket_connect('/ws') as ws:
            view = ws.receive_json()['robots'][0]['run']
        assert view['run_id'] == run_id and view['state'] == 'executing'
        assert 'waypoints' not in view and 'crossings' not in view
        assert client.get('/robots').json()[0]['run']['run_id'] == run_id
        assert client.get('/runs', params={'robot_id': ROBOT}).json()[0]['run_id'] == run_id
        assert client.get(f'/runs/{run_id}').json()['state'] == 'executing'
        assert client.get('/runs/nope').status_code == 404
        r = client.post(f'/robots/{ROBOT}/runs', json={
            'target_pin_id': 'p2', 'mode': 'through', 'photos': False, 'expect_stops': stops})
        assert r.status_code == 409
        assert client.post(f'/robots/{ROBOT}/cancel').json()['success'] is True
        assert client.get(f'/runs/{run_id}').json()['state'] == 'cancelled'


def test_run_ends_when_the_robot_drops_its_navplan(rig):
    # e.g. the robot stack restarted mid-route: no cancel could ever end the run
    async def scenario():
        await rig.ex.load()
        run = await rig.go()
        rig.status()                       # status not caught up yet: the run waits
        assert rig.run(run['run_id'])['state'] == 'executing'
        rig.drive(run, 'navigating', 'executing')
        rig.status(navigation_state='unlocalized')
        await rig.ex.idle()
        out = rig.run(run['run_id'])
        assert out['state'] == 'errored'
        assert out['message'] == f'The robot is no longer running this route (navplan {run["navplan_id"]}).'
        assert (await rig.go())['state'] == 'executing'
    run_async(scenario())


# -- event log ------------------------------------------------------------------------------

class LogRecorder:
    def __init__(self):
        self.entries = []

    def add(self, robot_id, severity, kind, message, source='robot', run_id=None, data=None,
            at=None, mission_id=None):
        self.entries.append((severity, kind, message, source, run_id))


def test_run_events_go_to_the_event_log(rig):
    rec = LogRecorder()
    rig.ex.event_log = rec

    async def scenario():
        await rig.ex.load()
        run = await rig.go()
        rig.drive(run, 'idle', 'completed', idx=-1)
        await rig.ex.idle()
        return run

    run = run_async(scenario())
    assert rec.entries[0][:2] == ('info', 'route') and 'POI1' in rec.entries[0][2]
    assert all(e[3] == 'c2' and e[4] == run['run_id'] for e in rec.entries)
    assert rec.entries[-1][0] == 'info' and 'Arrived at POI1' in rec.entries[-1][2]


def test_rejected_run_is_an_error_in_the_log(rig):
    rec = LogRecorder()
    rig.ex.event_log = rec
    rig.gw.script['navplan'] = [{'success': False, 'message': 'busy'}]

    async def scenario():
        await rig.ex.load()
        return await rig.go()

    run_async(scenario())
    assert rec.entries[-1][0] == 'error'
