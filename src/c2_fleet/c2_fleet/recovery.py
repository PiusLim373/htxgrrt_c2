"""Map-switch recovery choices: where to relocalize after a switch that did not converge.

A crossing (planner.crossings_of) maps its from_map onto its to_map by p' = R(turn)p + (tx, ty).
Poses are {map, x, y, yaw}.
"""

import math


def carry(pose, crossings):
    """(crossing, pose on its to_map) for the crossing nearest `pose` on pose's map, else None."""
    best = None
    for c in crossings:
        if c['from_map'] != pose['map']:
            continue
        d = math.hypot(c['at']['x'] - pose['x'], c['at']['y'] - pose['y'])
        if best is None or d < best[0]:
            best = (d, c)
    if best is None:
        return None
    c = best[1]
    cs, sn = math.cos(c['turn']), math.sin(c['turn'])
    return c, {'map': c['to_map'],
               'x': cs * pose['x'] - sn * pose['y'] + c['tx'],
               'y': sn * pose['x'] + cs * pose['y'] + c['ty'],
               'yaw': pose['yaw'] + c['turn']}


def crossing_into(crossings, map_id):
    """The first crossing onto `map_id` (no pose was frozen at the switch), else None."""
    return next((c for c in crossings if c['to_map'] == map_id), None)


def try_pose(try_no, carried, estimate):
    """Odd tries use the carried pose when there is one; even tries the robot's own estimate."""
    if carried is not None and try_no % 2 == 1:
        return carried
    return estimate
