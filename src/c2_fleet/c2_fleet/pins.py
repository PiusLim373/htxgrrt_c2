"""Graph pins: names, headings, switch pairs and how they fit the wall match of their maps.

Ported from c2_ui src/lib/c2Pins.js and c2Graph.js. A pin is a dict as the graph editor saves
it: {id, type, map, x, y, yaw, headingSet, label, order, pair (switches), source?}.
"""

import math

HEADING_TYPES = ('action', 'home', 'map_switch', 'pose', 'staging', 'charger')
MATCH_TOL_M = 0.05
MATCH_TOL_RAD = 0.05
# A robot this close to a pin is at it
AT_PIN_M = 0.5


def route_order(pins):
    return sorted(pins, key=lambda p: p.get('order') or 0)


def pins_of_type(pins, pin_type):
    return route_order([p for p in pins if p.get('type') == pin_type
                        and p.get('source') != 'mapping'])


def display_number(pin, pins):
    ids = [p['id'] for p in pins_of_type(pins, pin.get('type'))]
    return ids.index(pin['id']) + 1 if pin['id'] in ids else (pin.get('order') or 0) + 1


def default_name(pin, pins):
    n = display_number(pin, pins)
    t = pin.get('type')
    if t == 'home':
        # A lone Home is just "Home"; several are numbered like POIs.
        return f'Home {n}' if len(pins_of_type(pins, 'home')) > 1 else 'Home'
    if t == 'map_switch':
        return f'Map switch {n}'
    if t == 'staging':
        return f'Staging {n}'
    if t == 'charger':
        return f'Charger {n}'
    return f'POI{n}' if t == 'action' else f'Simple waypoint {n}'


def display_name(pin, pins):
    return pin.get('label') or default_name(pin, pins)


def is_at(pin, pose):
    """Whether a robot at pose {map, x, y} stands at `pin`."""
    return pose['map'] == pin['map'] \
        and math.hypot(pin['x'] - pose['x'], pin['y'] - pose['y']) < AT_PIN_M


def waypoint_at(pins, pose):
    """{id, name} of the nearest route pin the robot stands at, or None."""
    near = [p for p in pins if p.get('source') != 'mapping' and is_at(p, pose)] if pose else []
    if not near:
        return None
    pin = min(near, key=lambda p: math.hypot(p['x'] - pose['x'], p['y'] - pose['y']))
    return {'id': pin['id'], 'name': display_name(pin, pins)}


def effective_yaw(pin):
    if not pin or pin.get('type') not in HEADING_TYPES or not pin.get('headingSet'):
        return None
    return pin.get('yaw')


def yaw_to_quaternion(yaw):
    return {'x': 0, 'y': 0, 'z': math.sin(yaw / 2), 'w': math.cos(yaw / 2)}


def partner_of(pins, pin):
    """The switch paired with `pin`: both name each other, on different maps; else None."""
    if not pin or pin.get('type') != 'map_switch' or not pin.get('pair'):
        return None
    p = next((q for q in pins if q['id'] == pin['pair']), None)
    if p and p.get('type') == 'map_switch' and p.get('pair') == pin['id'] \
            and p['map'] != pin['map']:
        return p
    return None


def pin_key(pins, pin):
    """Traffic resource of a pin: a switch pair is one resource."""
    other = partner_of(pins, pin)
    if other:
        a, b = sorted((pin['id'], other['id']))
        return f'p:{a}+{b}'
    return f'p:{pin["id"]}'


def link_key(a_id, b_id):
    """Traffic resource of a link, either direction."""
    a, b = sorted((a_id, b_id))
    return f'l:{a}|{b}'


def saved_frame(alignments, from_map, to_map):
    """A wall-matched frame {turn, tx, ty} from `from` onto `to`, stored either way; or None."""
    alignments = alignments or {}
    f = alignments.get(f'{from_map}|{to_map}')
    if f:
        return {'turn': f['turn'], 'tx': f['tx'], 'ty': f['ty']}
    r = alignments.get(f'{to_map}|{from_map}')
    if not r:
        return None
    c, s = math.cos(-r['turn']), math.sin(-r['turn'])
    return {'turn': -r['turn'], 'tx': -(c * r['tx'] - s * r['ty']),
            'ty': -(s * r['tx'] + c * r['ty'])}


def apply_frame(f, p):
    c, s = math.cos(f['turn']), math.sin(f['turn'])
    return {'x': c * p['x'] - s * p['y'] + f['tx'], 'y': s * p['x'] + c * p['y'] + f['ty']}


def pair_problem(a, b, alignments):
    """Why no route may cross the switch pair a -> b, or None (c2_ui lib/c2PairMatch.js).

    Switches are sent exactly as saved. A pair whose auto match nobody chose, and which disagrees
    with the wall match of its maps, is refused instead of moved. Pins carry their shown names.
    """
    if a.get('match') == 'off' or b.get('match') == 'off':
        return None
    frame = saved_frame(alignments, a['map'], b['map'])
    if not frame:
        return None
    spot = apply_frame(frame, a)
    off_m = math.hypot(spot['x'] - b['x'], spot['y'] - b['y'])
    off = (a.get('yaw') or 0) + frame['turn'] - (b.get('yaw') or 0)
    off_rad = abs(math.atan2(math.sin(off), math.cos(off)))
    if off_m <= MATCH_TOL_M and off_rad <= MATCH_TOL_RAD:
        return None
    gap = f'{off_m:.2f} m off' if off_m > MATCH_TOL_M \
        else f'turned {math.floor(math.degrees(off_rad) + 0.5)}° off'
    return (f'{a["name"]} and {b["name"]} are {gap} the wall match of their maps. '
            'Choose Auto match on or off for them in the graph editor.')
