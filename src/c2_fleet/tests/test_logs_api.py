import pytest
from fastapi.testclient import TestClient
from pymongo import MongoClient

from c2_fleet.config import Settings
from c2_fleet.event_log import EventLog
from c2_fleet.main import create_app
from c2_fleet.registry import RobotRegistry

from conftest import MONGO_URL, TEST_DB, port_open

BODY = {'robot_id': 'go2_01', 'robot_info': {}, 'graph_maps_hash': '', 'ui_port': 3001,
        'rosbridge_port': 9090}


@pytest.fixture
def rig(tmp_path):
    if not port_open(27017):
        pytest.skip('c2_mongo not running')
    mongo = MongoClient(MONGO_URL, serverSelectionTimeoutMS=2000)
    db = mongo[TEST_DB]
    for name in ('logs', 'settings'):
        db[name].drop()
    log = EventLog(db['logs'], db['settings'])
    settings = Settings(mongo_url=MONGO_URL, maps_dir=str(tmp_path))
    with TestClient(create_app(settings, registry=RobotRegistry(), event_log=log)) as c:
        yield c, log
    for name in ('logs', 'settings'):
        db[name].drop()
    mongo.close()


def entries(client, log, **params):
    log.flush()
    res = client.get('/logs', params=params)
    assert res.status_code == 200, res.text
    return res.json()['entries']


def test_fleet_changes_and_refusals_are_logged(rig):
    client, log = rig
    for _ in range(3):
        client.post('/handshake', json=BODY, headers={'X-Forwarded-For': '10.0.0.5'})
    client.post('/robots', json={'ip': '10.0.0.5'})
    client.post('/handshake', json=BODY, headers={'X-Forwarded-For': '10.0.0.5'})
    client.delete('/robots/go2_01')
    got = [(e['kind'], e['severity']) for e in entries(client, log)]
    assert got == [('fleet', 'warning'), ('connection', 'info'), ('fleet', 'info'),
                   ('connection', 'warning')]


def test_filters_reach_the_query(rig):
    client, log = rig
    log.add('go2_01', 'info', 'navigation', 'Idle', at=10.0)
    log.add('b2_01', 'error', 'navigation', 'Navigation error', at=20.0)
    log.add('go2_01', 'warning', 'battery', 'Battery low: 40%', at=30.0)
    assert [e['at'] for e in entries(client, log, robot=['go2_01'])] == [30.0, 10.0]
    assert [e['at'] for e in entries(client, log, severity=['error', 'warning'])] == [30.0, 20.0]
    assert [e['at'] for e in entries(client, log, since=15, until=25)] == [20.0]
    assert [e['at'] for e in entries(client, log, kind=['battery'])] == [30.0]
    assert [e['at'] for e in entries(client, log, q='error')] == [20.0]


def test_bad_inputs_400(rig):
    client, _ = rig
    assert client.get('/logs', params={'severity': 'loud'}).status_code == 400
    assert client.get('/logs', params={'before': 'nope'}).status_code == 400
    assert client.put('/logs/retention', json={'days': 0}).status_code == 400


def test_meta_and_retention(rig):
    client, _ = rig
    meta = client.get('/logs/meta').json()
    assert meta['retention_days'] == 90 and 'route' in meta['kinds']
    assert client.put('/logs/retention', json={'days': 30}).json() == {'retention_days': 30}
    assert client.get('/logs/meta').json()['retention_days'] == 30


def test_no_event_log_503(tmp_path):
    settings = Settings(mongo_url='mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300',
                        maps_dir=str(tmp_path))
    with TestClient(create_app(settings, registry=RobotRegistry())) as c:
        assert c.get('/logs').status_code == 503
