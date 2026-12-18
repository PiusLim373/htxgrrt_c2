import math

from c2_mock.navplan import (
    arrival_pose, check_waypoints, quat_of, segment_count, switches_map, target_of, yaw_of)

MAPS = {'A', 'B'}


def pose(x, y, yaw=0.0):
    return {'position': {'x': x, 'y': y, 'z': 0.0}, 'orientation': quat_of(yaw)}


def wp(i, map_id, x, y, kind='simple', **extra):
    return {'id': i, 'name': f'p{i}', 'map_id': map_id, 'type': kind, 'pose': pose(x, y), **extra}


def msw(i, map_id, x, y, new_map, nx, ny):
    return wp(i, map_id, x, y, 'map_switch', new_map_id=new_map, new_map_pose=pose(nx, ny))


def test_unknown_map():
    assert check_waypoints([wp(1, 'C', 0, 0)], 'A', MAPS) == \
        "waypoint 0 (id 1): map 'C' does not exist"


def test_starts_on_other_map():
    assert check_waypoints([wp(1, 'B', 0, 0)], 'A', MAPS) == \
        "plan starts on map 'B' but the robot is localized on 'A'"


def test_map_change_without_switch():
    assert check_waypoints([wp(1, 'A', 0, 0), wp(2, 'B', 1, 0)], 'A', MAPS) == (
        "waypoint 1 (id 2) is on map 'B' but the robot will be on 'A'; a map change needs a "
        'map_switch waypoint before it')


def test_switch_without_new_map():
    w = wp(1, 'A', 0, 0, 'map_switch', new_map_pose=pose(1, 1))
    assert check_waypoints([w], 'A', MAPS) == \
        'waypoint 0 (id 1): map_switch waypoint has no new_map_id'


def test_switch_without_new_pose():
    unset = {'position': {'x': 0.0, 'y': 0.0, 'z': 0.0},
             'orientation': {'x': 0.0, 'y': 0.0, 'z': 0.0, 'w': 1.0}}
    w = wp(1, 'A', 0, 0, 'map_switch', new_map_id='B', new_map_pose=unset)
    assert check_waypoints([w], 'A', MAPS) == \
        'waypoint 0 (id 1): map_switch waypoint has no new_map_pose'
    w['new_map_pose'] = {'position': {'x': 1.0, 'y': 0.0, 'z': 0.0},
                         'orientation': {'x': 0.0, 'y': 0.0, 'z': 0.0, 'w': 0.0}}
    assert check_waypoints([w], 'A', MAPS) == \
        'waypoint 0 (id 1): map_switch waypoint has no new_map_pose'


def test_next_waypoint_on_wrong_map():
    plan = [msw(1, 'A', 0, 0, 'B', 1, 1), wp(2, 'A', 2, 2)]
    assert check_waypoints(plan, 'A', MAPS) == \
        "waypoint 0 (id 1) switches to 'B' but the next waypoint is on 'A'"


def test_valid_two_map_plan():
    plan = [wp(1, 'A', 1, 0), msw(2, 'A', 2, 0, 'B', 0.5, 0), wp(3, 'B', 1, 0)]
    assert check_waypoints(plan, 'A', MAPS) is None
    assert segment_count(plan) == 2
    assert switches_map(plan[1]) and not switches_map(plan[0])


def test_self_switch_is_plain():
    plan = [msw(1, 'A', 0, 0, 'A', 1, 1), wp(2, 'A', 2, 2)]
    assert check_waypoints(plan, 'A', MAPS) is None
    assert segment_count(plan) == 1
    assert not switches_map(plan[0])


def test_yaw_roundtrip():
    assert math.isclose(yaw_of(quat_of(1.2)), 1.2)


def test_target_and_arrival():
    w = wp(1, 'A', 1, 2)
    w['pose'] = pose(1, 2, 0.5)
    assert target_of(w, final=False) == (1, 2, None)
    t = target_of(w, final=True)
    assert t.x == 1 and t.y == 2 and math.isclose(t.yaw, 0.5)
    m = msw(2, 'A', 2, 0, 'B', 3, 4)
    m['new_map_pose'] = pose(3, 4, -1.0)
    new_map, x, y, yaw = arrival_pose(m)
    assert (new_map, x, y) == ('B', 3, 4) and math.isclose(yaw, -1.0)
