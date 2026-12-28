from fastapi.testclient import TestClient

from c2_fleet.config import Settings
from c2_fleet.main import create_app
from c2_fleet.pins import waypoint_at
from test_runs import MAP_A, rig  # noqa: F401  (fixture)


def pin(pid, x, **over):
    return {'id': pid, 'type': 'action', 'order': x, 'map': 'm1', 'x': x, 'y': 0, **over}


def at(x, m='m1'):
    return {'map': m, 'x': x, 'y': 0, 'yaw': 0}


def test_nearest_waypoint_within_reach():
    pins = [pin('a', 0), pin('b', 5), pin('s', 5.4, type='simple'), pin('o', 9, map='m2'),
            pin('photo', 7, source='mapping')]
    assert waypoint_at(pins, at(5.1)) == {'id': 'b', 'name': 'POI2'}
    assert waypoint_at(pins, at(5.3)) == {'id': 's', 'name': 'Simple waypoint 1'}
    assert waypoint_at(pins, at(1)) is None
    assert waypoint_at(pins, at(9)) is None
    assert waypoint_at(pins, at(7)) is None
    assert waypoint_at(pins, None) is None


def test_robot_view_names_its_waypoint(rig):  # noqa: F811
    p = next(p for p in rig.graphs.active_graph()['pins'] if p['map'] == MAP_A)
    app = create_app(Settings(), registry=rig.registry, gateway=rig.gw, executor=rig.ex)
    with TestClient(app) as client:
        def seen():
            return client.get('/robots').json()[0]['at_waypoint']
        rig.status(x=p['x'], y=p['y'])
        assert seen()['id'] == p['id']
        with client.websocket_connect('/ws') as ws:
            assert ws.receive_json()['robots'][0]['at_waypoint']['id'] == p['id']
        rig.status(x=p['x'], y=p['y'], localization_status='localization_lost')
        assert seen() is None
        rig.status(x=p['x'] + 0.6, y=p['y'] + 30)
        assert seen() is None
