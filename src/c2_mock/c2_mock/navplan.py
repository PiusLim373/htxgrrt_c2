"""Navplan checks and pose helpers, ported from goaway's navplan_processor (waypoints as dicts)."""

import math

from c2_mock.nav import Target

MAP_SWITCH = 'map_switch'
CHARGER = 'charger'
END_ACTIONS = ('idle', 'wait', 'station', 'charge')
# goaway_yasmin's tolerances for skipping a route the robot already stands at
XY_TOLERANCE_M = 0.25
YAW_TOLERANCE_RAD = 0.25


def yaw_of(q):
    x, y, z, w = (float(q.get(k, 0.0)) for k in ('x', 'y', 'z', 'w'))
    return math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))


def quat_of(yaw):
    return {'x': 0.0, 'y': 0.0, 'z': math.sin(yaw / 2), 'w': math.cos(yaw / 2)}


def _xy(pose):
    p = (pose or {}).get('position') or {}
    return float(p.get('x', 0.0)), float(p.get('y', 0.0))


def _quat(pose):
    q = (pose or {}).get('orientation')
    # A missing orientation is a ROS default: identity
    return q if isinstance(q, dict) else {'x': 0.0, 'y': 0.0, 'z': 0.0, 'w': 1.0}


def pose_unset(pose):
    """Identity pose at the origin (a field left out), or an all-zero quaternion."""
    p = (pose or {}).get('position') or {}
    q = _quat(pose)
    qv = [float(q.get(k, 0.0)) for k in ('x', 'y', 'z', 'w')]
    if qv == [0.0, 0.0, 0.0, 0.0]:
        return True
    pv = [float(p.get(k, 0.0)) for k in ('x', 'y', 'z')]
    return pv == [0.0, 0.0, 0.0] and qv == [0.0, 0.0, 0.0, 1.0]


def switches_map(wp):
    """A map_switch that changes map; one naming its own map is a plain waypoint."""
    return wp.get('type') == MAP_SWITCH and wp.get('new_map_id', '') != wp.get('map_id')


def _label(map_id):
    return f"'{map_id}'"


def check_waypoints(waypoints, current_map, map_ids):
    """None if the waypoints make a valid route from current_map, else the reason."""
    cur = current_map
    for i, wp in enumerate(waypoints):
        where = f"waypoint {i} (id {wp.get('id')})"
        map_id = wp.get('map_id', '')
        if map_id not in map_ids:
            return f'{where}: map {_label(map_id)} does not exist'
        if i == 0 and map_id != cur:
            return (f'plan starts on map {_label(map_id)} but the robot is localized on '
                    f'{_label(cur)}')
        if map_id != cur:
            return (f'{where} is on map {_label(map_id)} but the robot will be on '
                    f'{_label(cur)}; a map change needs a map_switch waypoint before it')
        if wp.get('type') != MAP_SWITCH:
            continue
        new_map = wp.get('new_map_id', '')
        if not new_map:
            return f'{where}: map_switch waypoint has no new_map_id'
        if new_map not in map_ids:
            return f'{where}: new_map_id map {_label(new_map)} does not exist'
        if pose_unset(wp.get('new_map_pose')):
            return f'{where}: map_switch waypoint has no new_map_pose'
        if i + 1 < len(waypoints) and waypoints[i + 1].get('map_id') != new_map:
            return (f'{where} switches to {_label(new_map)} but the next waypoint is on '
                    f"{_label(waypoints[i + 1].get('map_id'))}")
        cur = new_map
    return None


def check_end_action(end_action, waypoints):
    """Why end_action is not valid for these waypoints, or None."""
    if not end_action:
        return f"plan has no end_action (one of {', '.join(END_ACTIONS)})"
    if end_action not in END_ACTIONS:
        return f"unknown end_action '{end_action}' (one of {', '.join(END_ACTIONS)})"
    if end_action == 'charge' and waypoints[-1].get('type') != CHARGER:
        return 'end_action charge needs the last waypoint to be a charger'
    return None


def already_there(pose2, wp):
    """True when the robot (Pose2) stands within goaway's tolerance of wp's pose."""
    x, y = _xy(wp.get('pose'))
    if math.hypot(x - pose2.x, y - pose2.y) > XY_TOLERANCE_M:
        return False
    d = (yaw_of(_quat(wp.get('pose'))) - pose2.yaw + math.pi) % (2.0 * math.pi) - math.pi
    return abs(d) <= YAW_TOLERANCE_RAD


def segment_count(waypoints):
    return 1 + sum(1 for wp in waypoints if switches_map(wp))


def target_of(wp, final):
    x, y = _xy(wp.get('pose'))
    return Target(x, y, yaw_of(_quat(wp.get('pose'))) if final else None)


def arrival_pose(wp):
    """(new map id, x, y, yaw) where a switching map_switch lands."""
    pose = wp.get('new_map_pose')
    x, y = _xy(pose)
    return wp['new_map_id'], x, y, yaw_of(_quat(pose))
