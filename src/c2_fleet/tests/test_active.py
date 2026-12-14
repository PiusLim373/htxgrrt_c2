import pytest
from fastapi.testclient import TestClient

from c2_fleet.active import ActiveGraph
from c2_fleet.config import Settings
from c2_fleet.main import create_app
from c2_fleet.maps import maps_hash
from c2_fleet.registry import RobotRegistry

from conftest import register

A = '11111111-1111-4111-8111-111111111111'
B = '22222222-2222-4222-8222-222222222222'
NONE = {'graph_id': None, 'name': None, 'map_ids': [], 'expected_hash': ''}


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


def write_maps(folder, *ids):
    for i in ids:
        (folder / f'{i}.png').write_bytes(b'png ' + i.encode())
        (folder / f'{i}.yaml').write_text(f'name: {i}\n')


def activate(db, graph_id='g_a', maps=(A, B), name='site_a'):
    db.graphs.insert_one({'_id': graph_id, 'name': name, 'maps': list(maps), 'deletedAt': None})
    db.settings.insert_one({'_id': 'active_graph', 'graph_id': graph_id})


def test_current_none_when_unset(mongo_db, tmp_path):
    assert ActiveGraph(mongo_db, str(tmp_path)).current() == NONE


def test_current_none_when_graph_gone(mongo_db, tmp_path):
    mongo_db.settings.insert_one({'_id': 'active_graph', 'graph_id': 'g_gone'})
    assert ActiveGraph(mongo_db, str(tmp_path)).current() == NONE


def test_current_lists_maps_and_hash(mongo_db, tmp_path):
    write_maps(tmp_path, A, B)
    activate(mongo_db)
    cur = ActiveGraph(mongo_db, str(tmp_path)).current()
    assert cur['graph_id'] == 'g_a' and cur['name'] == 'site_a' and cur['map_ids'] == [A, B]
    assert cur['expected_hash'] == maps_hash(str(tmp_path), [A, B])


def test_missing_map_file_never_matches(mongo_db, tmp_path):
    write_maps(tmp_path, A)
    activate(mongo_db)
    cur = ActiveGraph(mongo_db, str(tmp_path)).current()
    assert cur['expected_hash'] not in ('', maps_hash(str(tmp_path), [A]))


def test_current_cached_for_ttl(mongo_db, tmp_path):
    write_maps(tmp_path, A, B)
    clock = Clock()
    active = ActiveGraph(mongo_db, str(tmp_path), ttl_sec=1.0, clock=clock)
    assert active.current() == NONE
    activate(mongo_db)
    clock.t = 0.5
    assert active.current() == NONE
    clock.t = 1.5
    assert active.current()['graph_id'] == 'g_a'


@pytest.fixture
def app_parts(mongo_db, tmp_path):
    write_maps(tmp_path, A, B)
    clock = Clock()
    active = ActiveGraph(mongo_db, str(tmp_path), ttl_sec=1.0, clock=clock)
    registry = RobotRegistry(expected_hash=lambda: active.current()['expected_hash'])
    settings = Settings(mongo_url='mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300',
                        maps_dir=str(tmp_path))
    app = create_app(settings, registry=registry, active_graph=active.current)
    with TestClient(app) as client:
        yield client, registry, clock, tmp_path


def test_handshake_returns_active_maps(mongo_db, app_parts):
    client, registry, _clock, tmp_path = app_parts
    activate(mongo_db)
    register(registry, ip='10.0.0.5')
    res = client.post('/handshake', headers={'X-Forwarded-For': '10.0.0.5'}, json={
        'robot_id': 'go2_01', 'robot_info': {}, 'graph_maps_hash': '', 'ui_port': 3001,
        'rosbridge_port': 9090})
    body = res.json()
    assert res.status_code == 200 and body['map_ids'] == [A, B]
    assert body['expected_hash'] == maps_hash(str(tmp_path), [A, B])
    assert (body['graph_id'], body['graph_name']) == ('g_a', 'site_a')
    robot = client.get('/robots/go2_01').json()
    assert (robot['graph_id'], robot['graph_name']) == ('g_a', 'site_a')


def test_maps_ok_true_when_hash_matches(mongo_db, app_parts):
    _client, registry, _clock, tmp_path = app_parts
    activate(mongo_db)
    register(registry)
    registry.on_status('go2_01', {'graph_maps_hash': maps_hash(str(tmp_path), [A, B])}, now=1.0)
    assert registry.get('go2_01', now=1.0)['maps_ok'] is True


def test_maps_ok_turns_false_when_a_map_changes(mongo_db, app_parts):
    _client, registry, clock, tmp_path = app_parts
    activate(mongo_db)
    register(registry)
    registry.on_status('go2_01', {'graph_maps_hash': maps_hash(str(tmp_path), [A, B])}, now=1.0)
    (tmp_path / f'{A}.png').write_bytes(b'edited')
    clock.t = 2.0
    assert registry.get('go2_01', now=1.0)['maps_ok'] is False


def test_maps_ok_with_no_active_graph(mongo_db, app_parts):
    _client, registry, _clock, _tmp = app_parts
    register(registry)
    registry.on_status('go2_01', {'graph_maps_hash': ''}, now=1.0)
    assert registry.get('go2_01', now=1.0)['maps_ok'] is True
