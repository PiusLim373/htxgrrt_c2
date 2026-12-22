import pytest

from tests.robot_util import make_robot, ready, run, st, wp

NO_END = 'plan has no end_action (one of idle, wait, station, charge)'
AT_STATION = 'robot is at a station; release it (/station_release) first'


def drive(r, end_action, kind='simple', x=1.0):
    ok, msg = r.navplan(7, [wp(1, 'A', x, 0, kind)], end_action)
    assert ok, msg
    run(r, 6.0)
    return st(r)


def test_empty_end_action_refused():
    r = ready(make_robot())
    assert r.navplan(7, [wp(1, 'A', 1, 0)], '') == (False, NO_END)
    assert r.navplan(7, [wp(1, 'A', 1, 0)], 'park') == (
        False, "unknown end_action 'park' (one of idle, wait, station, charge)")
    assert r.navplan(7, [wp(1, 'A', 1, 0)], 'charge') == (
        False, 'end_action charge needs the last waypoint to be a charger')


@pytest.mark.parametrize('end_action,kind,state', [
    ('idle', 'simple', 'idle'), ('wait', 'simple', 'waiting'),
    ('station', 'poi', 'station'), ('charge', 'charger', 'charging')])
def test_end_states(end_action, kind, state):
    s = drive(ready(make_robot()), end_action, kind)
    assert s['navigation_state'] == state
    assert s['current_navplan_status'] == 'completed'


def test_station_refuses_plan_until_released():
    r = ready(make_robot())
    drive(r, 'station')
    assert r.navplan(8, [wp(1, 'A', 2, 0)], 'idle') == (False, AT_STATION)
    assert r.cancel() == (False, 'nothing to cancel')
    assert r.station_release() == (True, 'released from station')
    assert st(r)['navigation_state'] == 'idle'
    assert r.station_release() == (False, 'not at a station')
    assert r.navplan(8, [wp(1, 'A', 2, 0)], 'idle')[0]


def test_paused_at_station_shows_paused():
    r = ready(make_robot())
    drive(r, 'station')
    r.pause(True)
    assert st(r)['navigation_state'] == 'paused'
    r.pause(False)
    assert st(r)['navigation_state'] == 'station'


def test_station_survives_localization_loss():
    r = ready(make_robot())
    drive(r, 'station')
    r.lose_localization()
    assert st(r)['navigation_state'] == 'unlocalized'
    fut = r.relocalize('A', 1.0, 0.0, 0.0)
    run(r, 2.0)
    assert fut.result(timeout=0)[0]
    assert st(r)['navigation_state'] == 'station'


def test_same_spot_plan_skips_driving():
    r = ready(make_robot())
    before = st(r)['pose']
    ok, msg = r.navplan(9, [wp(1, 'A', 0.1, 0.0, yaw=0.1)], 'wait')
    assert ok, msg
    r.tick(0.2)
    s = st(r)
    assert s['navigation_state'] == 'waiting'
    assert s['current_navplan_id'] == 9 and s['current_navplan_status'] == 'completed'
    assert s['pose'] == before


@pytest.mark.parametrize('end_action,kind', [('wait', 'simple'), ('charge', 'charger')])
def test_waiting_and_charging_accept_plans(end_action, kind):
    r = ready(make_robot())
    drive(r, end_action, kind)
    ok, msg = r.navplan(8, [wp(1, 'A', 2, 0)], 'idle')
    assert ok, msg
    run(r, 0.4)
    assert st(r)['navigation_state'] == 'navigating'


def test_stack_restart_clears_station():
    r = ready(make_robot())
    drive(r, 'station')
    r.boot()
    assert r.station_release() == (False, 'not at a station')


def test_battery_charges_while_charging():
    r = ready(make_robot())
    r.battery_set(15)
    drive(r, 'charge', 'charger')
    before = st(r)['battery_percentage']
    run(r, 60.0)
    assert st(r)['battery_percentage'] > before
    run(r, 3000.0, step=5.0)
    assert st(r)['battery_percentage'] == 100
