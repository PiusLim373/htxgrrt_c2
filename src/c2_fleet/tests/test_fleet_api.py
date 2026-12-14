import pytest
from fastapi.testclient import TestClient

from c2_fleet.config import Settings
from c2_fleet.main import create_app
from c2_fleet.registry import RobotRegistry

BODY = {'robot_id': 'go2_01', 'robot_info': {'type': 'quadruped', 'model': 'go2'},
        'graph_maps_hash': '', 'ui_port': 3001, 'rosbridge_port': 9090}


def calls_from(client, ip, body=BODY):
    return client.post('/handshake', json=body, headers={'X-Forwarded-For': ip})


@pytest.fixture
def client(tmp_path):
    settings = Settings(mongo_url='mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300',
                        maps_dir=str(tmp_path))
    with TestClient(create_app(settings, registry=RobotRegistry())) as c:
        yield c


def test_pending_lists_caller(client):
    calls_from(client, '10.0.0.5')
    p = client.get('/pending', params={'ip': '10.0.0.5'}).json()
    assert len(p) == 1 and p[0]['robot_id'] == 'go2_01' and p[0]['kind'] == 'new'
    assert p[0]['robot_info'] == BODY['robot_info']
    assert client.get('/pending', params={'ip': '10.0.0.6'}).json() == []


def test_add_robot_201(client):
    calls_from(client, '10.0.0.5')
    res = client.post('/robots', json={'ip': '10.0.0.5'})
    assert res.status_code == 201 and res.json()['robot_id'] == 'go2_01'
    assert [r['robot_id'] for r in client.get('/robots').json()] == ['go2_01']


def test_add_without_caller_404(client):
    assert client.post('/robots', json={'ip': '10.0.0.5'}).status_code == 404


def test_add_bad_ip_400(client):
    assert client.post('/robots', json={'ip': ''}).status_code == 400


def test_add_twice_409(client):
    calls_from(client, '10.0.0.5')
    client.post('/robots', json={'ip': '10.0.0.5'})
    # the same robot_id calling from a second machine
    calls_from(client, '10.0.0.6')
    p = client.get('/pending').json()
    assert p[0]['kind'] == 'ip_changed'
    assert client.post('/robots', json={'ip': '10.0.0.6'}).status_code == 404


def test_accept_ip(client):
    calls_from(client, '10.0.0.5')
    client.post('/robots', json={'ip': '10.0.0.5'})
    calls_from(client, '10.0.0.7')
    res = client.post('/robots/go2_01/accept-ip')
    assert res.status_code == 200 and res.json()['ip'] == '10.0.0.7'
    assert calls_from(client, '10.0.0.7').status_code == 200


def test_accept_ip_404(client):
    assert client.post('/robots/go2_01/accept-ip').status_code == 404


def test_delete_robot(client):
    calls_from(client, '10.0.0.5')
    client.post('/robots', json={'ip': '10.0.0.5'})
    assert client.delete('/robots/go2_01').status_code == 204
    assert client.get('/robots').json() == []
    assert client.delete('/robots/go2_01').status_code == 404
    assert calls_from(client, '10.0.0.5').status_code == 403
