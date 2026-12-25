"""Robot commands: when C2 may send one, and how long it waits for the robot's answer.

Stopping a robot (pause, cancel) or releasing it from a station is never blocked by
out-of-date maps; anything that uses the maps (relocalize, a route, photos at a pin) is.
"""

TIMEOUTS = {'relocalize': 70, 'navplan': 25, 'pause': 8, 'cancel': 8, 'photos': 20,
            'station_release': 8, 'mission': 10}
USES_MAPS = ('relocalize', 'navplan', 'photos')
MAPS_OUT_OF_DATE = 'Maps out of date: restart the robot stack'


class CommandTimeout(Exception):
    """The robot did not answer in time."""


class GatewayDown(Exception):
    """C2 has no connection to the MQTT broker."""


def blocker(view, kind):
    """Why `kind` may not go to the robot (`view` = registry view), or None."""
    if view is None:
        return 'unknown robot'
    if not view.get('online'):
        return 'robot is offline'
    if (view.get('status') or {}).get('c2_status') != 'connected':
        return 'robot is not connected to C2'
    if kind in USES_MAPS and view.get('maps_ok') is not True:
        return MAPS_OUT_OF_DATE
    if kind == 'photos' and not view.get('cameras'):
        return 'this robot has no cameras'
    return None


def in_active_graph(map_ids, active):
    """Why these maps can't be used (`active` = ActiveGraph.current()), or None."""
    if not active or not active.get('graph_id'):
        return 'no active graph'
    for m in map_ids:
        if m not in active['map_ids']:
            return f'map {m} is not in the active graph'
    return None
