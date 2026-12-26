"""Missions in Mongo: numbering, history filters, restart, retention, and the HTTP API."""

import asyncio
import time

import pytest
from fastapi.testclient import TestClient

from c2_fleet.config import Settings
from c2_fleet.event_log import EventLog
from c2_fleet.main import create_app
from c2_fleet.missions import MissionEngine
from c2_fleet.schedules import Scheduler
from c2_mock.robot import done_future
from mission_core.executor import MissionExecutor
from mission_core.store import Store

from test_missions import goto, photos, wait
from test_runs import ROBOT, Rig
from test_schedules import TZ


@pytest.fixture
def rig(mongo_db, tmp_path):
    for name in ('missions', 'workflows', 'schedules', 'logs'):
        mongo_db[name].drop()
    r = Rig(mongo_db, tmp_path, cameras=('front',))
    r.registry.handshake(ROBOT, {}, '10.0.0.5', 3001, 9090, 1.0, cameras=('front',),
                         skills=('mission',))
    r.robot = Robot(r, tmp_path / 'robot')
    r.tmp = tmp_path
    r.engine = lambda **kw: MissionEngine(
        r.registry, r.gw, r.ex, lambda wid: mongo_db['workflows'].find_one({'_id': wid}),
        collection=mongo_db['missions'], settings=mongo_db['settings'],
        photos_dir=str(tmp_path / 'photos'), **kw)
    r.eng = r.engine(event_log=EventLog(mongo_db['logs']))
    yield r
    for name in ('missions', 'workflows', 'schedules', 'logs'):
        mongo_db[name].drop()


class Robot:
    """The robot's executor behind the fake gateway: its body does everything at once."""

    def __init__(self, rig, root):
        self.rig, self.gw = rig, rig.gw
        self.held = []       # reports C2 has not been given yet
        self.acks = []
        self.ex = MissionExecutor(self, self, Store(root))
        plain = self.gw.request

        async def request(robot_id, kind, args, timeout):
            if kind != 'mission':
                if kind == 'navplan':
                    ok, msg = self.ex.command('leg', {**args['mission'],
                                                      'navplan_id': args['navplan_id']}).result(1)
                    assert ok, msg
                return await plain(robot_id, kind, args, timeout)
            ok, msg = self.ex.command(args['op'], args).result(1)
            return {'success': ok, 'message': msg}
        self.gw.request = request
        self.gw.publish = lambda _rid, _kind, a: (
            self.acks.append(a['seq']), self.ex.ack(a['mission_id'], a['seq']))

    def tick(self, eng):
        self.ex.tick()
        out, self.held = self.held, []
        for data in out:
            eng.on_report(ROBOT, data)

    def _status(self):
        return self.rig.registry.get(ROBOT, time.time())['status']

    def pose(self):
        s = self._status()
        return {'map': s['current_map_id'], **{k: s['pose']['position'][k] for k in 'xy'}}

    def nav(self):
        s = self._status()
        return {'navplan_id': s['current_navplan_id'], 'status': s['current_navplan_status'],
                'paused': s['is_paused']}

    def va_on(self):
        return None

    def photos(self, folder):
        return done_future((True, 'ok', 1))

    def pause(self, on):
        return done_future((True, 'ok'))

    stop = lambda self: done_future((True, 'ok'))  # noqa: E731

    def online(self):
        return True

    def report(self, data):
        self.held.append(data)

    def upload(self, *_args):
        return done_future('retry')


def flow(rig, *blocks, wid='w_1', name='Patrol', **over):
    rig.db['workflows'].replace_one({'_id': wid}, {
        'name': name, 'graph_id': 'g1', 'priority': 50, 'blocks': list(blocks), **over}, upsert=True)
    return wid


async def until(rig, eng, done, sec=5):
    end = time.time() + sec
    while time.time() < end:
        await eng.tick()
        rig.robot.tick(eng)
        await asyncio.sleep(0.02)
        if done():
            return True
    return False


def past(rig, no, state='completed', robot='go2_01', ended=1000.0, name='Patrol', **over):
    mid = f'm_{no:032x}'
    m = {'mission_id': mid, 'no': no, 'name': name, 'workflow_id': 'w_1', 'blocks': [], 'at': None,
         'state': state, 'robot_id': robot, 'shots': [], 'anomalies': [], 'message': '',
         'ended_at': ended, 'rev': 0, **over}
    rig.db['missions'].insert_one({**m, '_id': mid})
    return mid


def test_numbers_and_history(rig):
    for no, (state, robot, ended, name) in enumerate([
            ('completed', 'a', 100.0, 'Patrol'), ('failed', 'b', 200.0, 'Night loop'),
            ('cancelled', 'a', 300.0, 'Patrol'), ('running', 'a', None, 'Patrol')], 1):
        past(rig, no, state, robot, ended, name)

    def nos(**kw):
        return [m['no'] for m in rig.eng.history(**kw)['missions']]
    assert nos() == [3, 2, 1]
    assert nos(robots=['a']) == [3, 1] and nos(states=['failed', 'completed']) == [2, 1]
    assert nos(since=150, until=250) == [2]
    assert nos(text='night') == [2] and nos(text='#3') == [3]
    page = rig.eng.history(limit=2)
    assert [m['no'] for m in rig.eng.history(limit=2, before=page['next'])['missions']] == [1]
    with pytest.raises(ValueError):
        rig.eng.history(before='nonsense')


def test_c2_restart_mid_route_carries_on(rig):
    wid = flow(rig, goto('p2'), photos(), wait(1))

    async def go():
        await rig.ex.load()
        await rig.eng.load()
        a = rig.eng.create(wid)
        mid = a['mission_id']

        def leg():
            return rig.eng.get(mid)['leg']
        assert await until(rig, rig.eng, leg)
        run_id = leg()['run_id']
        b = rig.eng.create(wid, priority=80)
        assert (a['no'], b['no']) == (1, 2)
        # c2_fleet restarts while the robot drives, and misses the photo
        rig.ex = rig.executor()
        rig.drive(rig.ex.get_run(run_id), 'waiting', 'completed')
        for _ in range(8):
            rig.robot.ex.tick()
            rig.robot.held.clear()
        await rig.ex.load()
        eng = rig.engine()
        await eng.load()
        assert eng.mission_of(ROBOT)['label'] == 'Patrol #1'
        assert await until(rig, eng, lambda: eng.get(mid)['state'] == 'completed', sec=12)
        m = eng.get(mid)
        assert m['done'] == 3 and len(m['shots']) == 1
        assert len(rig.gw.sent('navplan')) == 1
        assert [e['text'] for e in m['events']].count('1 photo taken at P2') <= 1
        assert sum('1 photo taken' in e['text'] for e in m['events']) == 1
    asyncio.run(go())


def test_nothing_is_confirmed_while_mongo_is_down(rig):
    wid = flow(rig, wait(100))

    async def go():
        await rig.ex.load()
        await rig.eng.load()
        mid = rig.eng.create(wid)['mission_id']
        assert await until(rig, rig.eng, lambda: rig.robot.acks)
        col, n = rig.eng._col, len(rig.robot.acks)

        class Down:
            def __getattr__(self, _name):
                raise ConnectionError('down')
        rig.eng._col = Down()
        rig.robot.ex.command('pause', {'mission_id': mid})
        assert await until(rig, rig.eng, lambda: rig.eng.get(mid)['state'] == 'paused')
        assert len(rig.robot.acks) == n
        rig.eng._col = col
        assert await until(rig, rig.eng, lambda: len(rig.robot.acks) > n, sec=8)
        assert col.find_one({'_id': mid})['state'] == 'paused'
    asyncio.run(go())


def test_missions_the_old_c2_ran_end_with_a_reason(rig):
    going = past(rig, 1, 'running', ended=None, need=None, steps={}, events=[], leg=None)
    queued = past(rig, 2, 'queued', robot=None, ended=None, need=None, steps={}, events=[],
                  want_robot='other', robot_type=None, priority=50, created_at=1.0,
                  queue_why='', schedule_id=None)

    async def go():
        await rig.ex.load()
        await rig.eng.load()
        await rig.eng.tick()
    asyncio.run(go())
    m = rig.eng.get(going)
    assert m['state'] == 'failed' and 'start it again' in m['message']
    assert rig.eng.get(queued)['state'] == 'queued'


def test_late_uploads_are_marked_on_ended_missions(rig):
    mid = past(rig, 1, seq=5, uploaded=[])
    rig.eng.uploaded(mid, 'shot_1')
    rig.eng.uploaded(mid, 'shot_1')
    rig.eng.uploaded('m_nope', 'shot_1')
    assert rig.eng.get(mid)['uploaded'] == ['shot_1']


def test_old_missions_go_with_their_photos(rig):
    old, new = past(rig, 1, ended=1000.0), past(rig, 2, ended=time.time())
    for mid in (old, new):
        (rig.tmp / 'photos' / mid).mkdir(parents=True)
    rig.eng._prune(time.time())
    assert rig.eng.get(old) is None and rig.eng.get(new)
    assert not (rig.tmp / 'photos' / old).exists() and (rig.tmp / 'photos' / new).exists()


def test_last_workflow_is_the_last_one_a_person_started(rig):
    wid, other = flow(rig, photos()), flow(rig, wait(1))
    assert rig.eng.last_workflow() is None
    rig.eng.create(other)
    rig.eng.create(wid)
    rig.eng.create(other, schedule_id='s_1')
    assert rig.eng.last_workflow() == wid
    assert rig.engine().last_workflow() == wid


def test_api(rig, monkeypatch):
    wid = flow(rig, photos(), goto('p2'))
    sched = Scheduler(rig.eng, TZ, collection=rig.db['schedules'])
    app = create_app(Settings(db='c2_test', maps_dir=str(rig.tmp), photos_dir=str(rig.tmp / 'photos')),
                     registry=rig.registry, gateway=rig.gw, executor=rig.ex,
                     event_log=EventLog(rig.db['logs']), missions=rig.eng, scheduler=sched)
    with TestClient(app) as c:
        ranked = c.post('/missions/candidates', json={'workflow_id': wid}).json()
        assert ranked[0]['robot_id'] == ROBOT and ranked[0]['why'] is None
        assert c.post('/missions', json={'workflow_id': 'w_nope'}).status_code == 409
        r = c.post('/missions', json={'workflow_id': wid, 'robot_id': ROBOT, 'priority': 75})
        assert r.status_code == 201
        mid = r.json()['mission_id']

        def state():
            rig.status()
            rig.robot.tick(rig.eng)
            return c.get(f'/missions/{mid}').json()
        end = time.time() + 5
        while time.time() < end and not state()['leg']:
            time.sleep(0.05)
        m = state()
        assert m['state'] == 'running' and m['priority'] == 75 and len(m['shots']) == 1
        with c.websocket_connect('/ws') as ws:
            msg = ws.receive_json()
            assert msg['missions'][0]['mission_id'] == mid
            assert msg['robots'][0]['mission']['label'] == 'Patrol #1'
        busy = c.post(f'/robots/{ROBOT}/runs', json={'target_pin_id': 'p2', 'mode': 'through',
                                                     'expect_stops': []})
        assert busy.status_code == 409 and 'Patrol #1' in busy.json()['detail']
        assert c.post(f'/missions/{mid}/resume', json={}).status_code == 409
        assert c.get('/missions/last-workflow').json() == {'workflow_id': wid}
        assert c.post(f'/missions/{mid}/cancel', json={'why': 'x' * 201}).status_code == 400
        m = c.post(f'/missions/{mid}/cancel', json={'why': 'Testing'}).json()
        assert (m['state'], m['message']) == ('cancelled', 'Cancelled by the operator: Testing')
        assert c.post('/missions/m_nope/pause').status_code == 404
        assert c.get('/missions', params={'state': 'cancelled'}).json()['missions'][0]['no'] == 1
        said = [e['message'] for e in c.get('/logs', params={'mission_id': mid}).json()['entries']]
        assert 'Patrol #1: Created' in said
        assert any(t.startswith('Patrol #1: [Take photos] 1 photo taken') for t in said)

        when = {'repeat': 'daily', 'from': '2026-12-24', 'time': '09:00'}
        body = {'name': 'Morning', 'workflow_id': wid, 'priority': 50, 'when': when}
        assert c.post('/schedules', json={**body, 'name': ' '}).status_code == 400
        s = c.post('/schedules', json=body).json()
        cal = c.get('/schedules/calendar', params={'start': time.time(),
                                                   'end': time.time() + 3 * 86400}).json()
        assert cal['starts'] and cal['starts'][0]['schedule_id'] == s['id']
        at = cal['starts'][0]['at']
        assert c.post(f'/schedules/{s["id"]}/skip', json={'at': at}).json()['next'] > at
        assert c.put(f'/schedules/{s["id"]}', json={**body, 'enabled': False}).json()['next'] is None
        assert c.delete(f'/schedules/{s["id"]}').status_code == 204
        assert c.get('/schedules').json() == []


def test_auto_return_is_kept_over_a_restart(rig):
    rig.db['settings'].delete_one({'_id': 'auto_return'})

    async def go():
        a = rig.engine()
        await a.load()
        assert a.returns.enabled
        a.returns.arm(ROBOT, 'Patrol #1')
        b = rig.engine()
        await b.load()
        assert b.returns.view(ROBOT) is not None
        b.returns.set_enabled(False)
        c = rig.engine()
        await c.load()
        assert not c.returns.enabled and c.returns.view(ROBOT) is None
        c.returns.arm(ROBOT, 'Patrol #2')
        assert c.returns.view(ROBOT) is None
    asyncio.run(go())
    rig.db['settings'].delete_one({'_id': 'auto_return'})


def test_auto_return_api(rig):
    rig.db['settings'].delete_one({'_id': 'auto_return'})
    app = create_app(Settings(db='c2_test', maps_dir=str(rig.tmp)), registry=rig.registry,
                     gateway=rig.gw, executor=rig.ex, missions=rig.eng)
    with TestClient(app) as c:
        assert c.get('/settings/auto-return').json() == {'enabled': True}
        rig.eng.returns.arm(ROBOT, 'Patrol #1')
        assert c.get(f'/robots/{ROBOT}').json()['returning'] == {'why': ''}
        c.post(f'/robots/{ROBOT}/cancel')
        assert c.get(f'/robots/{ROBOT}').json()['returning'] is None
        assert c.put('/settings/auto-return', json={'enabled': False}).json() == {'enabled': False}
    rig.db['settings'].delete_one({'_id': 'auto_return'})
