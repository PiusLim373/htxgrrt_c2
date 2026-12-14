import math

import pytest

from c2_fleet.recovery import carry, crossing_into, try_pose


def crossing(from_map, to_map, at, turn=0.0, tx=0.0, ty=0.0, name='x'):
    return {'from_map': from_map, 'to_map': to_map, 'at': at, 'turn': turn, 'tx': tx, 'ty': ty,
            'rest_stops': [{'id': name}], 'rest_waypoints': []}


def test_carry_turns_and_moves():
    c = crossing('A', 'B', {'x': 1.0, 'y': 0.0}, turn=math.pi / 2, tx=3.0, ty=4.0)
    got, pose = carry({'map': 'A', 'x': 1.0, 'y': 0.0, 'yaw': 0.25}, [c])
    assert got is c
    assert pose['map'] == 'B'
    assert pose['x'] == pytest.approx(3.0)
    assert pose['y'] == pytest.approx(5.0)
    assert pose['yaw'] == pytest.approx(0.25 + math.pi / 2)


def test_carry_picks_nearest_crossing_on_the_pose_map():
    far = crossing('A', 'B', {'x': 10.0, 'y': 0.0}, name='far')
    near = crossing('A', 'C', {'x': 1.0, 'y': 1.0}, name='near')
    other_map = crossing('B', 'A', {'x': 0.0, 'y': 0.0}, name='other')
    got, pose = carry({'map': 'A', 'x': 0.5, 'y': 0.5, 'yaw': 0.0}, [far, other_map, near])
    assert got is near
    assert pose['map'] == 'C'


def test_carry_none_off_the_route():
    assert carry({'map': 'Z', 'x': 0, 'y': 0, 'yaw': 0}, [crossing('A', 'B', {'x': 0, 'y': 0})]) \
        is None
    assert carry({'map': 'A', 'x': 0, 'y': 0, 'yaw': 0}, []) is None


def test_crossing_into_first_match():
    a = crossing('A', 'B', {'x': 0, 'y': 0}, name='1')
    b = crossing('B', 'C', {'x': 0, 'y': 0}, name='2')
    c = crossing('C', 'B', {'x': 0, 'y': 0}, name='3')
    assert crossing_into([a, b, c], 'B') is a
    assert crossing_into([a, b, c], 'C') is b
    assert crossing_into([a, b, c], 'A') is None


def test_try_pose_alternates():
    carried, est = {'map': 'B', 'x': 1}, {'map': 'B', 'x': 2}
    assert try_pose(1, carried, est) is carried
    assert try_pose(2, carried, est) is est
    assert try_pose(3, carried, est) is carried
    assert try_pose(1, None, est) is est
    assert try_pose(2, carried, None) is None
