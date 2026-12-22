import math

from tests.robot_util import localize, make_robot, msw, ready, run, st, wp


def two_map_plan():
    return [wp(1, 'A', 1, 0), msw(2, 'A', 2, 0, 'B', 0.5, 0), wp(3, 'B', 1.5, 0)]


def record(robot, seconds, key='navplan_waypoint_index', step=0.2):
    seen = []
    t = 0.0
    while t < seconds:
        robot.tick(step)
        v = st(robot)[key]
        if not seen or seen[-1] != v:
            seen.append(v)
        t += step
    return seen


def test_navplan_admission_order():
    r = make_robot()
    assert r.navplan(7, [], 'idle') == (False, 'plan has no waypoints')
    assert r.navplan(7, [wp(1, 'A', 1, 0)], 'idle') == (False, 'no map is loaded')
    r.relocalize('A', 0, 0, 0)
    r.pause(False)
    assert r.navplan(7, [wp(1, 'A', 1, 0)], 'idle') == (
        False, "robot is not localized (localization_status 'pending')")
    run(r, 2.0)
    assert r.navplan(7, [wp(1, 'B', 1, 0)], 'idle') == (
        False, "plan starts on map 'B' but the robot is localized on 'A'")
    assert r.navplan(7, [wp(1, 'A', 5, 0)], 'idle')[0]
    run(r, 0.4)
    assert r.navplan(8, [wp(1, 'A', 1, 0)], 'idle') == (
        False, "robot is 'navigating'; cancel the current goal and wait for 'canceled' first")


def test_navplan_refused_while_paused():
    r = localize(make_robot())
    assert r.navplan(7, [wp(1, 'A', 1, 0)], 'idle') == (
        False, "robot is 'paused'; cancel the current goal and wait for 'canceled' first")


def test_navplan_accepted():
    r = ready(make_robot())
    assert r.navplan(7, two_map_plan(), 'idle') == (True, 'navplan 7 accepted (3 waypoints, 2 segments), ends idle')
    s = st(r)
    assert s['current_navplan_id'] == 7 and s['current_navplan_status'] == 'accepted'
    r.tick(0.2)
    s = st(r)
    assert s['current_navplan_status'] == 'executing'
    assert s['navigation_state'] == 'navigating'
    assert s['navplan_waypoint_index'] == 0 and s['navplan_waypoint_count'] == 3


def test_single_map_completes():
    r = ready(make_robot())
    r.navplan(7, [wp(1, 'A', 1, 0), wp(2, 'A', 2, 1, yaw=1.0)], 'idle')
    assert record(r, 20) == [0, 1, -1]
    s = st(r)
    assert s['current_navplan_status'] == 'completed' and s['navigation_state'] == 'idle'
    assert s['current_navplan_id'] == 7
    p = s['pose']['position']
    assert math.hypot(p['x'] - 2, p['y'] - 1) <= 0.1


def test_driving_drains_battery():
    r = ready(make_robot())
    r.navplan(7, [wp(1, 'A', 40, 0)], 'idle')
    run(r, 60, step=1.0)
    assert st(r)['navigation_state'] == 'navigating'
    assert st(r)['battery_percentage'] < 100


def test_map_switch_sequence():
    r = ready(make_robot())
    r.navplan(7, two_map_plan(), 'idle')
    states, maps = [], []
    idx = []
    for _ in range(150):
        r.tick(0.2)
        s = st(r)
        for seq, v in ((states, s['navigation_state']), (maps, s['current_map_id']),
                       (idx, s['navplan_waypoint_index'])):
            if not seq or seq[-1] != v:
                seq.append(v)
        if s['navigation_state'] == 'map_switching':
            assert s['localization_status'] == 'pending'
    assert states == ['navigating', 'map_switching', 'navigating', 'idle']
    assert maps == ['A', 'B']
    assert idx == [0, 1, 2, -1]
    s = st(r)
    assert s['current_navplan_status'] == 'completed' and s['current_map_id'] == 'B'
    assert s['localization_status'] == 'localized'


def test_switch_lands_on_new_pose():
    r = ready(make_robot())
    r.navplan(7, two_map_plan(), 'idle')
    for _ in range(150):
        r.tick(0.2)
        if st(r)['current_map_id'] == 'B':
            break
    p = st(r)['pose']['position']
    assert (p['x'], p['y']) == (0.5, 0.0)


def test_switch_as_last_waypoint_completes():
    r = ready(make_robot())
    r.navplan(7, [wp(1, 'A', 1, 0), msw(2, 'A', 2, 0, 'B', 0.5, 0)], 'idle')
    run(r, 30)
    s = st(r)
    assert s['current_navplan_status'] == 'completed' and s['current_map_id'] == 'B'
    assert s['navigation_state'] == 'idle' and s['navplan_waypoint_index'] == -1


def test_cancel():
    r = ready(make_robot())
    r.navplan(7, [wp(1, 'A', 5, 0)], 'idle')
    run(r, 2.0)
    assert r.cancel() == (True, 'cancel requested')
    before = st(r)['pose']['position']
    run(r, 2.0)
    s = st(r)
    assert s['pose']['position'] == before
    assert s['current_navplan_status'] == 'cancelled' and s['navigation_state'] == 'canceled'
    assert s['navplan_waypoint_index'] == -1
    assert r.cancel() == (False, 'nothing to cancel')


def test_new_plan_after_cancel():
    r = ready(make_robot())
    r.navplan(7, [wp(1, 'A', 5, 0)], 'idle')
    run(r, 1.0)
    r.cancel()
    ok, _ = r.navplan(8, [wp(1, 'A', 0, 1)], 'idle')
    assert ok
    run(r, 20)
    assert st(r)['current_navplan_status'] == 'completed'
    assert st(r)['current_navplan_id'] == 8


def test_cancel_refused_during_switch():
    r = ready(make_robot())
    r.navplan(7, two_map_plan(), 'idle')
    for _ in range(150):
        r.tick(0.2)
        if st(r)['navigation_state'] == 'map_switching':
            break
    assert r.cancel() == (False, 'switching map; cancel once the next segment is under way')


def test_relocalize_refused_while_navigating():
    r = ready(make_robot())
    r.navplan(7, [wp(1, 'A', 5, 0)], 'idle')
    run(r, 0.4)
    ok, msg = r.relocalize('A', 0, 0, 0).result()
    assert not ok
    assert msg == ("Relocalize rejected: robot is 'navigating'; allowed: canceled, charging, "
                   'error, idle, map_switching, navigation_failed, paused, station, '
                   'unlocalized, waiting')


def test_pause_holds_route():
    r = ready(make_robot())
    r.navplan(7, [wp(1, 'A', 3, 0)], 'idle')
    run(r, 2.0)
    r.pause(True)
    before = st(r)['pose']['position']
    run(r, 2.0)
    s = st(r)
    assert s['pose']['position'] == before
    assert s['navigation_state'] == 'paused' and s['current_navplan_status'] == 'executing'
    r.pause(False)
    run(r, 20)
    assert st(r)['current_navplan_status'] == 'completed'
