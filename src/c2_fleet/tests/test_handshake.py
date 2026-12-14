import pytest
from fastapi.testclient import TestClient

from c2_fleet.config import Settings
from c2_fleet.main import create_app
from c2_fleet.registry import RobotRegistry

BODY = {'robot_id': 'go2_01', 'robot_info': {'model': 'go2'}, 'graph_maps_hash': '',
        'ui_port': 3001, 'rosbridge_port': 9090}
ROBOT = {'Host': '192.168.1.20:3010', 'X-Forwarded-For': '192.168.1.5'}


@pytest.fixture
def client(tmp_path):
    settings = Settings(mongo_url='mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300',
                        maps_dir=str(tmp_path))
    with TestClient(create_app(settings, registry=RobotRegistry())) as c:
        yield c


def add_robot(client, headers=ROBOT, body=BODY):
    client.post('/handshake', json=body, headers=headers)
    ip = headers['X-Forwarded-For'].split(',')[0].strip()
    assert client.post('/robots', json={'ip': ip}).status_code == 201


def test_handshake_403_for_unknown_robot(client):
    res = client.post('/handshake', json=BODY, headers=ROBOT)
    assert res.status_code == 403
    assert res.json()['detail'] == 'not registered in C2'
    assert client.get('/robots').json() == []


def test_handshake_ok_after_add(client):
    add_robot(client)
    res = client.post('/handshake', json=BODY, headers=ROBOT)
    assert res.status_code == 200
    assert res.json() == {'map_ids': [], 'expected_hash': '',
                          'base_url': 'http://192.168.1.20:3010/api/c2maps',
                          'mqtt': {'host': '192.168.1.20', 'port': 1883},
                          'graph_id': None, 'graph_name': None}
    robot = client.get('/robots/go2_01').json()
    assert robot['rosbridge_url'] == 'ws://192.168.1.5:9090' and robot['handshake_at']


def test_forwarded_host_wins(client):
    headers = {'Host': '127.0.0.1:3002', 'X-Forwarded-Host': '10.1.1.1:3010',
               'X-Forwarded-For': '10.1.1.9, 127.0.0.1'}
    add_robot(client, headers)
    res = client.post('/handshake', json=BODY, headers=headers)
    assert res.json()['mqtt']['host'] == '10.1.1.1'
    assert client.get('/robots/go2_01').json()['ui_url'] == 'http://10.1.1.9:3001'


def test_handshake_bad_robot_id(client):
    assert client.post('/handshake', json={**BODY, 'robot_id': '../x'}).status_code == 400


def test_handshake_bad_port(client):
    assert client.post('/handshake', json={**BODY, 'ui_port': 0}).status_code == 400


def test_ws_pushes_registered_robots_only(client):
    add_robot(client)
    client.post('/handshake', json={**BODY, 'robot_id': 'stray'},
                headers={**ROBOT, 'X-Forwarded-For': '192.168.1.99'})
    with client.websocket_connect('/ws') as ws:
        msg = ws.receive_json()
    assert [r['robot_id'] for r in msg['robots']] == ['go2_01']
