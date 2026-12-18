"""Test helpers shared by the robot tests."""

from c2_mock.navplan import quat_of
from c2_mock.robot import Config, Robot


def make_robot(maps=('A', 'B'), **cfg):
    r = Robot(Config(robot_id='mock_01', **cfg))
    r.handshake_ok(list(maps), 'hash1')
    return r


def run(robot, seconds, step=0.2):
    t = 0.0
    while t < seconds - 1e-9:
        robot.tick(step)
        t += step


def localize(robot, map_id='A', x=0.0, y=0.0, yaw=0.0):
    fut = robot.relocalize(map_id, x, y, yaw)
    run(robot, 2.0)
    ok, msg = fut.result(timeout=0)
    assert ok, msg
    return robot


def ready(robot, **kw):
    localize(robot, **kw)
    ok, msg = robot.pause(False)
    assert ok, msg
    return robot


def pose(x, y, yaw=0.0):
    return {'position': {'x': x, 'y': y, 'z': 0.0}, 'orientation': quat_of(yaw)}


def wp(i, map_id, x, y, kind='simple', yaw=0.0, **extra):
    return {'id': i, 'name': f'p{i}', 'map_id': map_id, 'type': kind, 'pose': pose(x, y, yaw),
            **extra}


def msw(i, map_id, x, y, new_map, nx, ny, nyaw=0.0):
    return wp(i, map_id, x, y, 'map_switch', new_map_id=new_map, new_map_pose=pose(nx, ny, nyaw))


def st(robot):
    return robot.status(0.0)
