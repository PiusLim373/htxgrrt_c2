import math

from c2_mock.nav import densify, Follower, Pose2, Target

DT = 0.05


def drive(targets, pose=Pose2(0.0, 0.0, 0.0), limit=30.0, vmax=0.5, wmax=1.0):
    f = Follower(vmax, wmax)
    f.start(pose, targets)
    poses, reached = [pose], [f.reached]
    t = 0.0
    while not f.done and t < limit:
        pose = f.step(pose, DT)
        poses.append(pose)
        reached.append(f.reached)
        t += DT
    return f, poses, reached, t


def test_densify_spacing():
    pts = densify([(0, 0), (1, 0)])
    assert len(pts) == 21
    gaps = [math.dist(a, b) for a, b in zip(pts, pts[1:])]
    assert max(gaps) <= 0.05 + 1e-9
    assert pts[-1] == (1, 0)


def test_straight_goal_reached():
    f, poses, _, t = drive([Target(2.0, 0.0, None)])
    assert f.done and t <= 6.0
    assert math.hypot(poses[-1].x - 2.0, poses[-1].y) <= 0.1


def test_final_yaw():
    f, poses, _, _ = drive([Target(1.0, 1.0, math.pi / 2)])
    assert f.done
    assert abs(poses[-1].yaw - math.pi / 2) <= 0.05


def test_turns_on_spot_when_behind():
    f = Follower(0.5, 1.0)
    p0 = Pose2(0.0, 0.0, 0.0)
    f.start(p0, [Target(-2.0, 0.0, None)])
    p1 = f.step(p0, DT)
    assert math.hypot(p1.x, p1.y) < 0.01
    assert p1.yaw != p0.yaw


def test_intermediate_counted():
    f, _, reached, _ = drive([Target(1, 0, None), Target(1, 1, None), Target(2, 1, None)])
    assert f.done
    steps = [b - a for a, b in zip(reached, reached[1:]) if b != a]
    assert steps == [1, 1, 1]
    assert reached[-1] == 3


def test_speed_limits():
    _, poses, _, _ = drive([Target(1, 0, None), Target(1, 1, None), Target(0, 2, 3.0)])
    for a, b in zip(poses, poses[1:]):
        assert math.hypot(b.x - a.x, b.y - a.y) <= 0.5 * DT + 1e-9
        dyaw = math.atan2(math.sin(b.yaw - a.yaw), math.cos(b.yaw - a.yaw))
        assert abs(dyaw) <= 1.0 * DT + 1e-9


def test_duplicate_and_zero_length_targets():
    f, _, _, _ = drive([Target(0, 0, None), Target(0, 0, None), Target(1, 0, None)])
    assert f.done
    assert f.reached == 3
