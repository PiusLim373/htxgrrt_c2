from tests.robot_util import make_robot, msw, ready, run, st, wp


def switch_plan():
    return [wp(1, 'A', 1, 0), msw(2, 'A', 2, 0, 'B', 0.5, 0), wp(3, 'B', 1.5, 0)]


def until(robot, state, limit=150):
    for _ in range(limit):
        robot.tick(0.2)
        if st(robot)['navigation_state'] == state:
            return
    raise AssertionError(f'never reached {state}')


def test_fall():
    r = ready(make_robot())
    r.navplan(7, [wp(1, 'A', 5, 0)], 'idle')
    run(r, 2.0)
    r.fall()
    s = st(r)
    assert s['walking_enabled'] is False and s['robot_mode'] == 'damping'
    assert s['is_paused'] is True and s['current_navplan_status'] == 'executing'
    before = s['pose']['position']
    run(r, 2.0)
    assert st(r)['pose']['position'] == before
    assert r.pause(False) == (False, "Unpause refused: the robot isn't walking (damping); WALK first")
    r.stand_up()
    s = st(r)
    assert s['walking_enabled'] is True and s['robot_mode'] == 'balance_stand'
    assert s['is_paused'] is True
    assert r.pause(False)[0]
    run(r, 30)
    assert st(r)['current_navplan_status'] == 'completed'


def test_fail_goal():
    r = ready(make_robot())
    assert r.fail_goal() == (False, 'nothing to fail')
    r.navplan(7, [wp(1, 'A', 5, 0)], 'idle')
    run(r, 1.0)
    assert r.fail_goal()[0]
    s = st(r)
    assert s['current_navplan_status'] == 'errored'
    assert s['navigation_state'] == 'navigation_failed' and s['navplan_waypoint_index'] == -1
    assert r.navplan(8, [wp(1, 'A', 0, 1)], 'idle')[0]


def test_lose_localization_while_driving():
    r = ready(make_robot())
    r.navplan(7, [wp(1, 'A', 5, 0)], 'idle')
    run(r, 1.0)
    r.lose_localization()
    s = st(r)
    assert s['localization_status'] == 'localization_lost'
    assert s['current_navplan_status'] == 'errored' and s['navigation_state'] == 'unlocalized'
    assert s['navplan_waypoint_index'] == -1


def test_lose_localization_while_idle():
    r = ready(make_robot())
    r.lose_localization()
    s = st(r)
    assert s['localization_status'] == 'localization_lost'
    assert s['navigation_state'] == 'unlocalized' and s['current_navplan_status'] == ''


def test_fail_next_switch():
    r = ready(make_robot())
    r.set_flag('fail_next_switch', True)
    r.navplan(7, switch_plan(), 'idle')
    until(r, 'unlocalized')
    s = st(r)
    assert s['current_map_id'] == 'B' and s['localization_status'] == 'failed'
    assert s['current_navplan_status'] == 'errored' and s['navplan_waypoint_index'] == -1
    assert r.view(0.0)['flags']['fail_next_switch'] is False
    r.relocalize('B', 0.5, 0, 0)
    run(r, 2.0)
    assert r.navplan(8, [wp(1, 'B', 1.5, 0)], 'idle')[0]
    run(r, 20)
    assert st(r)['current_navplan_status'] == 'completed'


def test_stuck():
    r = ready(make_robot())
    r.navplan(7, [wp(1, 'A', 3, 0)], 'idle')
    run(r, 1.0)
    r.set_flag('stuck', True)
    before = st(r)['pose']['position']
    run(r, 3.0)
    assert st(r)['pose']['position'] == before
    assert st(r)['navigation_state'] == 'navigating'
    r.set_flag('stuck', False)
    run(r, 20)
    assert st(r)['current_navplan_status'] == 'completed'


def test_pause_during_switch_holds_then_finishes():
    r = ready(make_robot())
    r.navplan(7, switch_plan(), 'idle')
    until(r, 'map_switching')
    r.pause(True)
    run(r, 5.0)
    s = st(r)
    assert s['navigation_state'] == 'paused' and s['current_map_id'] == 'A'
    assert r.cancel()[0] is False
    r.pause(False)
    run(r, 30)
    s = st(r)
    assert s['current_navplan_status'] == 'completed' and s['current_map_id'] == 'B'
