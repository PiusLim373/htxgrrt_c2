import math

import pytest

from c2_mock.robot import Config, Robot
from tests.robot_util import localize, make_robot, run, st

FIELDS = ['header', 'robot_info', 'pose', 'battery_percentage', 'robot_mode',
          'navigation_state', 'is_paused', 'localization_status', 'current_map_id',
          'current_navplan_id', 'current_navplan_status', 'navplan_waypoint_index',
          'navplan_waypoint_count', 'c2_status', 'graph_maps_hash', 'locomotion_policy',
          'height_scan_lost', 'walking_enabled']


def test_boot_state():
    r = Robot(Config(robot_id='mock_01'))
    s = r.status(0.0)
    assert s['navigation_state'] == 'paused'  # overlays initializing, as on goaway
    assert r.relocalize('A', 0, 0, 0).result()[1].endswith('still initializing (waiting for the C2 handshake)')
    assert s['localization_status'] == 'not_started'
    assert s['is_paused'] is True and s['walking_enabled'] is True
    assert s['robot_mode'] == 'balance_stand'
    assert s['c2_status'] == 'connecting'
    assert s['current_map_id'] == '' and s['current_navplan_id'] == 0
    assert s['navplan_waypoint_index'] == -1
    assert s['battery_percentage'] == 100


def test_status_shape():
    r = Robot(Config(robot_id='mock_01'))
    s = r.status(12.5)
    assert list(s) == FIELDS
    assert s['header'] == {'stamp': {'sec': 12, 'nanosec': 500000000}, 'frame_id': 'map'}
    assert s['robot_info'] == {'robot_id': 'mock_01', 'type': 'quadruped',
                               'make': 'unitree_robotics', 'model': 'go2'}
    assert s['locomotion_policy'] == 'htx' and s['height_scan_lost'] is False
    r2 = localize(make_robot(), x=1.0, y=2.0, yaw=1.0)
    p = st(r2)['pose']
    assert p['position'] == {'x': 1.0, 'y': 2.0, 'z': 0.0}
    assert math.isclose(p['orientation']['z'], math.sin(0.5))
    assert math.isclose(p['orientation']['w'], math.cos(0.5))


def test_handshake_ok():
    s = st(make_robot())
    assert s['c2_status'] == 'connected'
    assert s['navigation_state'] == 'paused'  # boots paused; underlying state unlocalized
    r = make_robot()
    r.pause(False)
    assert st(r)['navigation_state'] == 'unlocalized'
    assert st(r)['graph_maps_hash'] == 'hash1'


def test_relocalize_pending_then_localized():
    r = make_robot()
    fut = r.relocalize('A', 1.0, 2.0, 0.5)
    r.tick(1.0)
    assert not fut.done()
    assert st(r)['localization_status'] == 'pending'
    assert st(r)['current_map_id'] == 'A'
    r.tick(1.0)
    ok, msg = fut.result(timeout=0)
    assert ok and msg == "Map 'A' loaded; Localization succeeded (mock)"
    r.pause(False)
    s = st(r)
    assert s['localization_status'] == 'localized' and s['navigation_state'] == 'idle'
    assert s['pose']['position']['x'] == 1.0


def test_relocalize_unknown_map():
    fut = make_robot().relocalize('X', 0, 0, 0)
    assert fut.done()
    assert fut.result() == (False, "Relocalize rejected: map 'X' does not exist")


def test_relocalize_refused_while_initializing():
    fut = Robot(Config(robot_id='mock_01')).relocalize('A', 0, 0, 0)
    assert fut.result() == (
        False, 'Relocalize rejected: still initializing (waiting for the C2 handshake)')


def test_relocalize_refused_while_one_runs():
    r = make_robot()
    r.relocalize('A', 0, 0, 0)
    ok, msg = r.relocalize('A', 0, 0, 0).result()
    assert not ok and msg == 'Relocalize rejected: a localization is already running'


def test_relocalize_fails_flag():
    r = make_robot()
    r.set_flag('relocalize_fails', True)
    fut = r.relocalize('A', 0, 0, 0)
    run(r, 2.0)
    ok, msg = fut.result(timeout=0)
    assert not ok and msg.startswith('Localization failed: ')
    r.pause(False)
    assert st(r)['localization_status'] == 'failed'
    assert st(r)['navigation_state'] == 'unlocalized'


def test_unpause_wording():
    r = make_robot()
    assert r.pause(False) == (True, 'Unpaused: nav cmd_vel drives, UI cmd_vel ignored')
    assert st(r)['is_paused'] is False
    assert r.pause(True) == (True, 'Paused: UI cmd_vel drives, nav cmd_vel ignored')
    assert st(r)['navigation_state'] == 'paused'


def test_battery_drain_and_scale():
    r = make_robot()
    run(r, 300, step=1.0)
    assert st(r)['battery_percentage'] == 99
    r.battery_full()
    r.set_time_scale(5)
    run(r, 60, step=1.0)
    assert st(r)['battery_percentage'] == 99
    r.battery_full()
    r.set_flag('battery_drain', False)
    run(r, 600, step=1.0)
    assert st(r)['battery_percentage'] == 100
    r.battery_set(15)
    assert st(r)['battery_percentage'] == 15


def test_time_scale_validation():
    with pytest.raises(ValueError):
        make_robot().set_time_scale(3)


def test_unknown_flag():
    with pytest.raises(ValueError):
        make_robot().set_flag('nope', True)


def test_video_analytics_and_sound():
    r = Robot(Config('mock_01'))
    assert r.set_va(True, ['fire'])[0] and r.sees('fire') and not r.sees('intrusion')
    assert r.set_sound(True, 'siren', 'loop')[0]
    assert r.view(0.0)['va'] == ['fire'] and r.view(0.0)['sound']['clip'] == 'siren'
    r.set_va(False)
    r.set_sound(True, 'chime', 'once')
    assert not r.sees('fire') and r.view(0.0)['sound'] is None
