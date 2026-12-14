import base64
import json
import time

import pytest
from fastapi.testclient import TestClient

from c2_fleet.config import Settings
from c2_fleet.main import create_app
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
