import time

import pytest
from fastapi.testclient import TestClient

from c2_fleet.commands import (
    CommandTimeout, MAPS_OUT_OF_DATE, TIMEOUTS, blocker, in_active_graph)
from c2_fleet.config import Settings
from c2_fleet.main import create_app
from c2_fleet.registry import RobotRegistry

from conftest import register

HASH = 'h1'
CONNECTED = {'c2_status': 'connected', 'graph_maps_hash': HASH}


def view(**over):
    v = {'robot_id': 'go2_01', 'online': True, 'status': dict(CONNECTED), 'maps_ok': True,
         'cameras': []}
    v.update(over)
    return v


class FakeGateway:
    def __init__(self, reply=None, error=None):
        self.calls = []
        self.reply = reply or {'success': True, 'message': 'ok'}
        self.error = error

    def start(self):
        pass

    def stop(self):
        pass

    def connected(self):
        return True

    async def request(self, robot_id, kind, args, timeout):
        self.calls.append((robot_id, kind, args, timeout))
        if self.error:
            raise self.error
        return self.reply


def test_timeouts():
    assert TIMEOUTS == {'relocalize': 70, 'navplan': 25, 'pause': 8, 'cancel': 8, 'photos': 20,
                        'station_release': 8, 'mission': 10}


@pytest.mark.parametrize('v, kind, reason', [
    (None, 'pause', 'unknown robot'),
    (view(online=False), 'pause', 'robot is offline'),
    (view(status={'c2_status': 'connecting'}), 'cancel', 'robot is not connected to C2'),
    (view(maps_ok=False), 'relocalize', MAPS_OUT_OF_DATE),
    (view(maps_ok=None), 'navplan', MAPS_OUT_OF_DATE),
    (view(maps_ok=False), 'photos', MAPS_OUT_OF_DATE),
    (view(), 'photos', 'this robot has no cameras'),
])
def test_blocker_cases(v, kind, reason):
    assert blocker(v, kind) == reason


@pytest.mark.parametrize('kind', ['pause', 'cancel', 'station_release'])
def test_stop_commands_ignore_maps(kind):
    assert blocker(view(maps_ok=False), kind) is None


def test_blocker_allows():
    assert blocker(view(), 'relocalize') is None
    assert blocker(view(cameras=['front']), 'photos') is None


def test_in_active_graph():
    active = {'graph_id': 'g_a', 'map_ids': ['m1', 'm2']}
    assert in_active_graph(['m1', 'm2'], active) is None
    assert in_active_graph(['m3'], active) == 'map m3 is not in the active graph'
    assert in_active_graph(['m1'], None) == 'no active graph'


@pytest.fixture
def make_client(tmp_path):
    def make(gateway, maps_ok=True, active=None):
        settings = Settings(mongo_url='mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300',
                            maps_dir=str(tmp_path))
        reg = RobotRegistry(expected_hash=lambda: HASH)
        register(reg)
        status = dict(CONNECTED, graph_maps_hash=HASH if maps_ok else 'old')
        reg.on_status('go2_01', status, now=time.time())
        graph = active if active is not None else {'graph_id': 'g_a', 'name': 'a',
                                                   'map_ids': ['m1'], 'expected_hash': HASH}
        app = create_app(settings, registry=reg, gateway=gateway, active_graph=lambda: graph)
        return TestClient(app)
    return make


def test_relocalize_sends(make_client):
    gw = FakeGateway()
    with make_client(gw) as c:
        res = c.post('/robots/go2_01/relocalize', json={'map_id': 'm1', 'x': 1, 'y': 2, 'yaw': 0.5})
    assert res.status_code == 200 and res.json() == {'success': True, 'message': 'ok'}
    assert gw.calls == [('go2_01', 'relocalize', {'map_id': 'm1', 'x': 1.0, 'y': 2.0, 'yaw': 0.5},
                         70)]


def test_relocalize_refused_when_maps_out_of_date(make_client):
    gw = FakeGateway()
    with make_client(gw, maps_ok=False) as c:
        res = c.post('/robots/go2_01/relocalize', json={'map_id': 'm1', 'x': 0, 'y': 0, 'yaw': 0})
    assert res.status_code == 409 and res.json()['detail'] == MAPS_OUT_OF_DATE
    assert gw.calls == []


def test_pause_allowed_when_maps_out_of_date(make_client):
    gw = FakeGateway()
    with make_client(gw, maps_ok=False) as c:
        assert c.post('/robots/go2_01/pause', json={'paused': True}).status_code == 200
        assert c.post('/robots/go2_01/cancel').status_code == 200
    assert [k for _, k, _, _ in gw.calls] == ['pause', 'cancel']


def test_release_route_sends_command(make_client):
    gw = FakeGateway(reply={'success': True, 'message': 'released from station'})
    with make_client(gw, maps_ok=False) as c:
        res = c.post('/robots/go2_01/release')
    assert res.status_code == 200
    assert res.json() == {'success': True, 'message': 'released from station'}
    assert gw.calls == [('go2_01', 'station_release', {}, 8)]


def test_relocalize_map_not_in_active_graph(make_client):
    with make_client(FakeGateway()) as c:
        res = c.post('/robots/go2_01/relocalize', json={'map_id': 'mX', 'x': 0, 'y': 0, 'yaw': 0})
    assert res.status_code == 409 and 'not in the active graph' in res.json()['detail']


def test_robot_refusal_is_200_with_success_false(make_client):
    gw = FakeGateway(reply={'success': False, 'message': 'nothing to cancel'})
    with make_client(gw) as c:
        res = c.post('/robots/go2_01/cancel')
    assert res.status_code == 200 and res.json() == {'success': False,
                                                      'message': 'nothing to cancel'}


def test_command_timeout_is_504(make_client):
    with make_client(FakeGateway(error=CommandTimeout('no answer'))) as c:
        assert c.post('/robots/go2_01/pause', json={'paused': False}).status_code == 504


def test_unknown_robot_409(make_client):
    with make_client(FakeGateway()) as c:
        assert c.post('/robots/nope/pause', json={'paused': True}).status_code == 409


def test_no_gateway_503(make_client):
    with make_client(None) as c:
        assert c.post('/robots/go2_01/pause', json={'paused': True}).status_code == 503


def test_handshake_stores_cameras(tmp_path):
    settings = Settings(mongo_url='mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300',
                        maps_dir=str(tmp_path))
    body = {'robot_id': 'go2_01', 'robot_info': {}, 'graph_maps_hash': '', 'ui_port': 3001,
            'rosbridge_port': 9090, 'cameras': ['front']}
    hdr = {'X-Forwarded-For': '10.0.0.5'}
    with TestClient(create_app(settings, registry=RobotRegistry())) as c:
        c.post('/handshake', json=body, headers=hdr)
        assert c.get('/pending').json()[0]['cameras'] == ['front']
        assert c.post('/robots', json={'ip': '10.0.0.5'}).json()['cameras'] == ['front']
        c.post('/handshake', json={**body, 'cameras': ['front', 'wrist']}, headers=hdr)
        assert c.get('/robots/go2_01').json()['cameras'] == ['front', 'wrist']


class LogRecorder:
    def __init__(self):
        self.entries = []

    def start(self):
        pass

    def stop(self):
        pass

    def add(self, robot_id, severity, kind, message, **kw):
        self.entries.append((severity, kind, message, kw.get('source')))


@pytest.mark.parametrize('gateway, severity, says', [
    (FakeGateway(), 'info', 'Pause sent; the robot answered: ok'),
    (FakeGateway(reply={'success': False, 'message': 'not navigating'}), 'warning',
     'not navigating'),
    (FakeGateway(error=CommandTimeout('no reply')), 'warning', 'not sent'),
])
def test_commands_are_logged(tmp_path, gateway, severity, says):
    settings = Settings(mongo_url='mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300',
                        maps_dir=str(tmp_path))
    reg = RobotRegistry(expected_hash=lambda: HASH)
    register(reg)
    reg.on_status('go2_01', dict(CONNECTED), now=time.time())
    rec = LogRecorder()
    app = create_app(settings, registry=reg, gateway=gateway, event_log=rec)
    with TestClient(app) as c:
        c.post('/robots/go2_01/pause', json={'paused': True})
    cmd = [e for e in rec.entries if e[1] == 'command']
    assert len(cmd) == 1 and cmd[0][0] == severity and says in cmd[0][2] and cmd[0][3] == 'c2'
