import base64
import json
import time
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from c2_fleet.config import Settings
from c2_fleet.main import create_app
from c2_fleet.missions import MissionEngine
from c2_fleet.photos import MAX_UPLOAD_BYTES, PhotoTokens, save_set
from c2_fleet.registry import RobotRegistry
from c2_fleet.runs import RunExecutor

from test_runs import ROBOT, FakeGateway, Rig


def test_token_one_time_and_ip_bound():
    tokens = PhotoTokens(ttl=30)
    t = tokens.issue('go2_01', '10.0.0.5', 'g1', 'p2', 100.0)
    assert tokens.take(t, '10.0.0.9', 101.0) is None          # wrong IP
    assert tokens.take(t, '10.0.0.5', 101.0) == {
        'robot_id': 'go2_01', 'ip': '10.0.0.5', 'graph_id': 'g1', 'pin_id': 'p2'}
    assert tokens.take(t, '10.0.0.5', 102.0) is None          # used
    assert tokens.take('nope', '10.0.0.5', 102.0) is None


def test_token_expires():
    tokens = PhotoTokens(ttl=30)
    t = tokens.issue('go2_01', '10.0.0.5', 'g1', 'p2', 100.0)
    assert tokens.take(t, '10.0.0.5', 130.5) is None


# -- the store ------------------------------------------------------------------------------

JPEG = b'\xff\xd8\xff\xe0fake-jpeg'
PNG = b'\x89PNG\r\n\x1a\nfake-png'


def frame(camera, data, fmt='jpeg'):
    return {'camera': camera, 'format': fmt, 'data': base64.b64encode(data).decode()}


def test_save_set_replaces_old_files_and_writes_index(tmp_path):
    names = save_set(tmp_path, 'g1', 'p2', [frame('front', JPEG), frame('rear', PNG, 'png')],
                     0.0)
    assert names == ['p2_front.jpg', 'p2_rear.png']
    d = tmp_path / 'g1'
    assert (d / 'p2_front.jpg').read_bytes() == JPEG
    assert (d / 'p2_rear.png').read_bytes() == PNG
    index = json.loads((d / 'index.json').read_text())
    assert index == {'p2': {'takenAt': '1970-01-01T00:00:00.000Z',
                            'snapshots': ['p2_front.jpg', 'p2_rear.png']}}
    save_set(tmp_path, 'g1', 'p3', [frame('front', JPEG)], 1.0)
    assert save_set(tmp_path, 'g1', 'p2', [frame('front', PNG, 'png')], 2.0) == ['p2_front.png']
    assert not (d / 'p2_front.jpg').exists() and not (d / 'p2_rear.png').exists()
    index = json.loads((d / 'index.json').read_text())
    assert index['p2']['snapshots'] == ['p2_front.png']
    assert index['p3']['snapshots'] == ['p3_front.jpg']
    assert sorted(f.name for f in d.iterdir()) == ['index.json', 'p2_front.png', 'p3_front.jpg']


@pytest.mark.parametrize('graph_id, pin_id, frames', [
    ('../etc', 'p2', [frame('front', JPEG)]),
    ('g1', 'a/b', [frame('front', JPEG)]),
    ('g1', '..', [frame('front', JPEG)]),
    ('g1', 'p2', [frame('../x', JPEG)]),
    ('g1', 'p2', []),
    ('g1', 'p2', [{'camera': 'front', 'format': 'jpeg', 'data': 'not base64!'}]),
    ('g1', 'p2', [frame('front', JPEG), frame('front', JPEG)]),
])
def test_save_set_rejects_traversal_ids(tmp_path, graph_id, pin_id, frames):
    with pytest.raises(ValueError):
        save_set(tmp_path, graph_id, pin_id, frames, 0.0)
    assert list(tmp_path.iterdir()) == []


def test_upload_route_statuses(tmp_path):
    registry = RobotRegistry()
    ex = RunExecutor(registry, FakeGateway(), graphs=None)
    app = create_app(Settings(photos_dir=str(tmp_path)), registry=registry, executor=ex)
    robot = {'x-forwarded-for': '10.0.0.5'}
    with TestClient(app) as client:
        token = ex.tokens.issue('go2_01', '10.0.0.5', 'g1', 'p2', time.time())
        body = {'frames': [frame('front', JPEG)]}
        assert client.post(f'/photos/{token}', json=body,
                           headers={'x-forwarded-for': '10.0.0.9'}).status_code == 403
        r = client.post(f'/photos/{token}', json=body, headers=robot)
        assert r.status_code == 200, r.text
        assert r.json() == {'saved': ['p2_front.jpg']}
        assert (tmp_path / 'g1' / 'p2_front.jpg').read_bytes() == JPEG
        assert client.post(f'/photos/{token}', json=body, headers=robot).status_code == 403
        token = ex.tokens.issue('go2_01', '10.0.0.5', 'g1', 'p2', time.time())
        assert client.post(f'/photos/{token}', json={'frames': 'x'},
                           headers=robot).status_code == 400
        token = ex.tokens.issue('go2_01', '10.0.0.5', 'g1', 'p2', time.time())
        big = b'x' * (MAX_UPLOAD_BYTES + 1)
        r = client.post(f'/photos/{token}', content=big,
                        headers={**robot, 'content-type': 'application/json'})
        assert r.status_code == 413


def test_manual_photos_route(mongo_db, tmp_path):
    rig = Rig(mongo_db, tmp_path, cameras=['front'])
    rig.gw.script['photos'] = [{'success': True, 'message': '1 photo saved', 'count': 1}]
    app = create_app(Settings(photos_dir=str(tmp_path / 'photos')), registry=rig.registry,
                     gateway=rig.gw, executor=rig.ex)
    with TestClient(app) as client:
        r = client.post(f'/robots/{ROBOT}/photos', json={'graph_id': 'g1', 'pin_id': 'p2'})
        assert r.status_code == 200, r.text
        assert r.json() == {'state': 'done', 'count': 1, 'message': '1 photo saved'}
        assert rig.gw.sent('photos')[0]['upload_path'].startswith('/api/fleet/photos/')
        for body, detail in [
            ({'graph_id': 'g_other', 'pin_id': 'p2'}, 'that graph is not the active graph'),
            ({'graph_id': 'g1', 'pin_id': 'nope'}, 'no such point in the active graph'),
            ({'graph_id': 'g1', 'pin_id': 'home'},
             'Home is not a route Point of Interest: photos are taken only at those.'),
        ]:
            r = client.post(f'/robots/{ROBOT}/photos', json=body)
            assert (r.status_code, r.json()['detail']) == (409, detail)
        rig.status(graph_maps_hash='old')
        r = client.post(f'/robots/{ROBOT}/photos', json={'graph_id': 'g1', 'pin_id': 'p2'})
        assert r.status_code == 409


# -- a mission's photos, now or long after --------------------------------------------------------

MID = 'm_' + '1' * 32


@pytest.fixture
def late(mongo_db, tmp_path):
    """(post(key, ip=, **body), photos dir, mission doc) for a robot whose mission has ended."""
    mongo_db['missions'].drop()
    rig = Rig(mongo_db, tmp_path, cameras=['front'])
    mongo_db['missions'].insert_one({
        '_id': MID, 'mission_id': MID, 'state': 'completed', 'robot_id': ROBOT, 'graph_id': 'g1',
        'seq': 9, 'uploaded': [], 'rev': 1})
    eng = MissionEngine(rig.registry, rig.gw, rig.ex, lambda _w: None,
                        collection=mongo_db['missions'])
    out = tmp_path / 'photos'
    app = create_app(Settings(photos_dir=str(out)), registry=rig.registry, gateway=rig.gw,
                     executor=rig.ex, missions=eng)
    poi = next(p for p in rig.graphs.active_graph()['pins'] if p['id'] == 'p2')
    with TestClient(app) as client:
        def post(key, ip='10.0.0.5', mission=MID, **over):
            body = {'frames': [frame('front', JPEG)], 'at': 1000.0, 'sent_at': 1000.0,
                    'pose': {'map': poi['map'], 'x': poi['x'], 'y': poi['y']}, **over}
            return client.post(f'/missions/{mission}/photos/{key}', json=body,
                               headers={'x-forwarded-for': ip})
        post.client = client
        yield post, out, lambda: mongo_db['missions'].find_one({'_id': MID})
    mongo_db['missions'].drop()


def taken(out, folder, key):
    return json.loads((out / folder / 'index.json').read_text())[key]['takenAt']


def test_late_photos_go_to_the_mission_and_the_poi(late):
    post, out, doc = late
    for _ in range(2):          # its answer got lost: the robot sends them again
        assert post('shot_1').status_code == 200
    assert (out / MID / 'shot_1_front.jpg').exists() and (out / 'g1' / 'p2_front.jpg').exists()
    assert doc()['uploaded'] == ['shot_1']
    assert post('incident_1', pose=None).status_code == 200
    assert doc()['uploaded'] == ['shot_1', 'incident_1']


def test_newer_poi_photos_stay(late):
    post, out, _doc = late
    save_set(out, 'g1', 'p2', [frame('rear', PNG, 'png')], time.time() - 60)
    assert post('shot_1', at=0.0, sent_at=3600.0).status_code == 200    # taken an hour ago
    assert (out / 'g1' / 'p2_rear.png').exists() and not (out / 'g1' / 'p2_front.jpg').exists()
    assert (out / MID / 'shot_1_front.jpg').exists()
    assert post('shot_2', at=3590.0, sent_at=3600.0).status_code == 200
    assert (out / 'g1' / 'p2_front.jpg').exists() and not (out / 'g1' / 'p2_rear.png').exists()


def test_the_time_comes_from_the_mission_record(late, mongo_db):
    """C2 has already put that right for a robot with a wrong clock."""
    post, out, _doc = late
    then = time.time() - 3600
    mongo_db['missions'].update_one({'_id': MID}, {'$set': {
        'shots': [{'key': 'shot_1', 'at': then}],
        'anomalies': [{'n': 1, 'at': then + 60, 'image': 'incident_1'}]}})
    assert post('shot_1', at=5e9, sent_at=1000.0).status_code == 200
    assert post('incident_1', at=5e9, sent_at=1000.0).status_code == 200
    for key, at in (('shot_1', then), ('incident_1', then + 60)):
        took = datetime.fromisoformat(taken(out, MID, key).replace('Z', '+00:00')).timestamp()
        assert abs(took - at) < 1.1


def test_a_robot_at_a_new_ip_can_be_accepted_there(late):
    post, _out, doc = late
    assert post('shot_1', ip='10.0.0.77').status_code == 403
    client = post.client
    assert [(p['ip'], p['robot_id'], p['kind']) for p in client.get('/pending').json()] == [
        ('10.0.0.77', ROBOT, 'ip_changed')]
    assert client.post(f'/robots/{ROBOT}/accept-ip').json()['ip'] == '10.0.0.77'
    assert post('shot_1', ip='10.0.0.77').status_code == 200 and doc()['uploaded'] == ['shot_1']


def test_bad_mission_uploads(late):
    post, out, doc = late
    assert post('shot_1', ip='10.0.0.9').status_code == 403
    assert post('shot_1', mission='m_nope').status_code == 404
    for key in ('x', 'shot_', 'shot_1.jpg', 'index'):
        assert post(key).status_code == 400
    assert post('shot_1', frames=[]).status_code == 400
    assert post('shot_1', at='x').status_code == 400
    assert post('shot_1', frames=['x' * (MAX_UPLOAD_BYTES + 1)]).status_code == 413
    assert doc()['uploaded'] == [] and not out.exists()
