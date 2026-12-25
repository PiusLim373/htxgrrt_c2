"""Route planning over one graph spanning several maps: the source of truth for what C2 sends.

Ported from c2_ui src/lib/c2Graph.js (planRoute), src/lib/c2Pins.js (stopsToWaypoints) and the
Dashboard's destination checks; tests/test_planner.py pins it to the JS results. Reason texts
are the JS ones, except the editor is called "graph editor".

grid_for(map_id) -> {grid, info} | None; map_label(map_id) -> str.
"""

import math

from c2_fleet.geometry import clearance_at, way_between
from c2_fleet.pins import (
    display_name, display_number, effective_yaw, link_key, pair_problem, partner_of, pin_key,
    yaw_to_quaternion)

ROBOT_LEG = {'max_ratio': 3, 'margin_m': 3}
DESTINATION_TYPES = ('action', 'home', 'staging', 'charger')
# A robot this close to a pin is at it
AT_PIN_M = 0.5
PIN_LABELS = {'action': 'Point of Interest', 'simple': 'Simple Waypoint', 'home': 'Home',
              'map_switch': 'Map Switch', 'staging': 'Staging', 'charger': 'Charger'}
WAYPOINT_TYPE = {'action': 'poi', 'simple': 'simple', 'home': 'home', 'staging': 'staging',
                 'charger': 'charger'}
FIX = ' Fix it in the graph editor.'
INF = math.inf


def js_round(v):
    """Math.round: halves go up."""
    return math.floor(v + 0.5)


def robot_at(robot):
    """The robot's {map, x, y} rounded to 5 cm, as the planner uses it; None when unknown."""
    if not robot or not robot.get('map') or robot.get('x') is None or robot.get('y') is None:
        return None
    return {'map': robot['map'], 'x': js_round(robot['x'] * 20) / 20,
            'y': js_round(robot['y'] * 20) / 20}


def named_pins(pins):
    return [{**p, 'name': display_name(p, pins), 'number': display_number(p, pins)}
            for p in pins]


def _names(pts):
    return ' or '.join(p['name'] for p in pts[:2])


def where_it_breaks(nodes, adj, dist, goal, pins, map_label):
    """Names the missing link when no way reaches `goal` (same order and texts as the JS)."""
    reach = [p for p in nodes.values() if dist[p['id']] < INF]
    reach_maps = list(dict.fromkeys(p['map'] for p in reach))

    if not adj.get(goal['id']):
        return f'{goal["name"]} on {map_label(goal["map"])} has no links. ' \
               f'Link it to a nearby point.{FIX}'
    if goal['map'] in reach_maps:
        there = [p for p in reach if p['map'] == goal['map']]
        arrivals = [p for p in there if p['type'] == 'map_switch']
        how = 'arrives on' if arrivals else 'can get to on'
        return f'{goal["name"]} is not connected to {_names(arrivals or there)}, where the route ' \
               f'{how} {map_label(goal["map"])}. Link the points in between.{FIX}'
    exits = []
    for p in nodes.values():
        if p['type'] != 'map_switch' or p['map'] not in reach_maps:
            continue
        o = partner_of(pins, p)
        if not o or o['map'] in reach_maps:
            continue
        exits.append({'p': p, 'to': o['map'], 'reached': dist[p['id']] < INF})
    exits.sort(key=lambda e: e['to'] != goal['map'])
    stuck = next((e for e in exits if not e['reached']), None)
    if stuck:
        sp = stuck['p']
        on_map = [q for q in reach if q['map'] == sp['map']]
        linked = any(nodes.get(v, {}).get('map') == sp['map'] for v, _ in adj.get(sp['id'], []))
        head = f'{sp["name"]} on {map_label(sp["map"])} (goes to {map_label(stuck["to"])}) '
        tail = (f'is not joined to the points the robot can reach there, such as {_names(on_map)}.'
                if linked else
                f'has no links on {map_label(sp["map"])}. Link it to {_names(on_map)}.')
        return head + tail + FIX
    unpaired = [p for p in nodes.values() if p['type'] == 'map_switch'
                and p['map'] in reach_maps and not partner_of(pins, p)]
    out = f'No Map Switch pair joins {" or ".join(map_label(m) for m in reach_maps)} ' \
          f'to {map_label(goal["map"])}'
    if unpaired:
        verb = 'are' if len(unpaired) > 1 else 'is'
        out += f'. {_names(unpaired)} {verb} not linked to a partner yet.'
    else:
        out += '.'
    return out + FIX


def _adjacency(pins, links, nodes):
    """id -> [(id, metres)] over same-map links; a switch pair costs nothing."""
    adj = {k: [] for k in nodes}
    for lk in links:
        ia, _, ib = lk.partition('|')
        a, b = nodes.get(ia), nodes.get(ib)
        if not a or not b or a['map'] != b['map']:
            continue
        length = math.hypot(b['x'] - a['x'], b['y'] - a['y'])
        adj[a['id']].append((b['id'], length))
        adj[b['id']].append((a['id'], length))
    for p in pins:
        other = partner_of(pins, p)
        if other:
            adj[p['id']].append((other['id'], 0))
    return adj


def _dijkstra(nodes, adj, start_id, goal_id, blocked=frozenset(), key_of=None):
    """(dist, prev). A Staging pin is never passed through, only started from or reached.
    `blocked` holds traffic keys (key_of(id) for pins, link_key for links) to keep out of."""
    dist = {k: INF for k in nodes}
    prev = {}
    done = set()
    dist[start_id] = 0
    while True:
        u = None
        for k, d in dist.items():
            if k not in done and d < INF and (u is None or d < dist[u]):
                u = k
        if u is None or u == goal_id:
            break
        done.add(u)
        if u != start_id and nodes[u]['type'] == 'staging':
            continue
        for v, w in adj[u]:
            if blocked and (key_of(v) in blocked or (
                    nodes[u]['map'] == nodes[v]['map'] and link_key(u, v) in blocked)):
                continue
            if dist[u] + w < dist[v]:
                dist[v] = dist[u] + w
                prev[v] = u
    return dist, prev


def graph_path(pins, links, from_id, to_id, blocked=frozenset()):
    """Shortest way between two pins over the graph, keeping out of `blocked` traffic keys.
    {stops, length_m} or None."""
    nodes = {p['id']: {**p, 'name': display_name(p, pins)} for p in pins}
    if from_id not in nodes or to_id not in nodes:
        return None
    by_id = {p['id']: p for p in pins}
    dist, prev = _dijkstra(nodes, _adjacency(pins, links, nodes), from_id, to_id, blocked,
                           lambda k: pin_key(pins, by_id[k]))
    if dist[to_id] == INF:
        return None
    stops = []
    k = to_id
    while k is not None:
        stops.insert(0, nodes[k])
        k = prev.get(k)
    return {'stops': stops, 'length_m': dist[to_id]}


def plan_route(pins, links, robot, target_id, grid_for, map_label=lambda m: m):
    """Dijkstra over the graph; a switch pair costs nothing, so the robot changes map wherever
    the shortest way goes. {ok, reason} or {ok, stops, entry, length_m, robot_leg, legs}."""
    nodes = {p['id']: {**p, 'name': display_name(p, pins)} for p in pins}
    goal = nodes.get(target_id)
    if not goal:
        return {'ok': False, 'reason': 'That point is not in the route.'}
    if not robot:
        return {'ok': False,
                'reason': 'The robot is not localized on any map. Relocalize it first.'}
    here = [p for p in nodes.values() if p['map'] == robot['map']]
    if not here:
        return {'ok': False, 'reason': f'The robot is on {robot["map"]}, which is not in this '
                                       "route. Relocalize it on one of the route's maps."}
    robot_grid = grid_for(robot['map'])
    if not robot_grid:
        return {'ok': False, 'reason': f'Still loading {robot["map"]}, the map the robot is on.'}

    entry, entry_dist, robot_leg = None, INF, None
    by_straight = sorted(((math.hypot(p['x'] - robot['x'], p['y'] - robot['y']), p) for p in here),
                         key=lambda u: u[0])
    near, pin = by_straight[0]
    if near < AT_PIN_M:
        # It stands there, however close the pin is to a wall
        entry, entry_dist, robot_leg = pin, near, [{'x': q['x'], 'y': q['y']} for q in (robot, pin)]
    for straight, p in by_straight if entry is None else ():
        if straight >= entry_dist:
            break
        way = way_between(robot, p, robot_grid['grid'], robot_grid['info'], **ROBOT_LEG)
        if way and way['len'] < entry_dist:
            entry, entry_dist, robot_leg = p, way['len'], way['path']
    if not entry:
        return {'ok': False, 'reason': 'The robot cannot walk to any of the points from where it '
                                       'is. Add a Simple waypoint near the robot in the graph '
                                       'editor.'}

    adj = _adjacency(pins, links, nodes)
    dist, prev = _dijkstra(nodes, adj, entry['id'], goal['id'])

    if dist[goal['id']] == INF:
        return {'ok': False, 'entry': entry,
                'reason': where_it_breaks(nodes, adj, dist, goal, pins, map_label)}

    stops = []
    k = goal['id']
    while k is not None:
        stops.insert(0, nodes[k])
        k = prev.get(k)
    legs = [(stops[i - 1], stops[i]) for i in range(1, len(stops))
            if stops[i - 1]['map'] == stops[i]['map']]
    return {'ok': True, 'stops': stops, 'entry': entry, 'length_m': entry_dist + dist[goal['id']],
            'robot_leg': robot_leg, 'legs': legs}


def dest_reason(target, at, grid_for, map_label):
    """Why `target` can't be a destination now (the Dashboard's checks), or None."""
    if not target:
        return 'Pick a destination: a Point of Interest or Home.'
    if target['type'] not in DESTINATION_TYPES:
        return f'{target["name"]} is a {PIN_LABELS[target["type"]]}: the robot only passes ' \
               'through those. Pick a Point of Interest or Home.'
    g = grid_for(target['map'])
    if not g:
        return f'Still loading {map_label(target["map"])}.'
    if clearance_at(target, g['grid'], g['info']) == 0:
        return f'{target["name"]} is on a wall or in unmapped space. Move it in the graph editor.'
    if not at:
        return 'The robot is not localized on any map. Relocalize it first.'
    if target['map'] == at['map'] and math.hypot(at['x'] - target['x'], at['y'] - target['y']) < AT_PIN_M:
        return f'The robot is already at {target["name"]}.'
    return None


def crosses_at(stops, k):
    """Stop k is one of two switches in a row on different maps: where the route changes map."""
    def get(i):
        return stops[i] if 0 <= i < len(stops) else None
    s, nxt, prv = get(k), get(k + 1), get(k - 1)
    if not s or s['type'] != 'map_switch':
        return False
    return bool((nxt and nxt['type'] == 'map_switch' and nxt['map'] != s['map'])
                or (prv and prv['type'] == 'map_switch' and prv['map'] != s['map']))


def direct_plan(reason, target, at, route):
    """Go to: straight to the target on its map, else only the map switches and the target."""
    if reason:
        return None
    if target['map'] == at['map']:
        return {'ok': True, 'stops': [target], 'robot_leg': None, 'legs': [],
                'length_m': math.hypot(target['x'] - at['x'], target['y'] - at['y'])}
    if not route or not route['ok']:
        return None
    stops = route['stops']
    return {'ok': True, 'robot_leg': None, 'legs': [], 'length_m': route['length_m'],
            'stops': [s for k, s in enumerate(stops) if k == len(stops) - 1 or crosses_at(stops, k)]}


def _pose_of(p):
    yaw = effective_yaw(p)
    return {'position': {'x': p['x'], 'y': p['y'], 'z': 0},
            'orientation': yaw_to_quaternion(yaw if yaw is not None else 0)}


def stops_to_waypoints(stops):
    """Stops as htxgrrt_msgs/Waypoint dicts, each pin as saved; a switch pair crossing over is
    one map_switch."""
    out = []
    i = 0
    while i < len(stops):
        s = stops[i]
        nxt = stops[i + 1] if i + 1 < len(stops) else None
        base = {'id': len(out) + 1, 'name': s.get('name') or '', 'map_id': s['map'],
                'pose': _pose_of(s)}
        if s['type'] == 'map_switch' and nxt and nxt['type'] == 'map_switch' \
                and nxt['map'] != s['map']:
            out.append({**base, 'type': 'map_switch', 'new_map_id': nxt['map'],
                        'new_map_pose': _pose_of(nxt)})
            i += 2
        else:
            out.append({**base, 'type': WAYPOINT_TYPE.get(s['type'], 'simple')})
            i += 1
    return out


def _crossed_pairs(stops):
    return [(k, stops[k], stops[k + 1]) for k in range(len(stops) - 1)
            if stops[k]['type'] == 'map_switch' and stops[k + 1]['type'] == 'map_switch'
            and stops[k]['map'] != stops[k + 1]['map']]


def crossings_of(stops):
    """Per switch pair in `stops`: the rigid frame from its map to the next (p' = R(turn)p + t),
    as the two pins put it, and the rest of the route after it. What the run executor needs to
    recover a failed switch."""
    out = []
    for k, a, b in _crossed_pairs(stops):
        turn = (effective_yaw(b) or 0) - (effective_yaw(a) or 0)
        c, s = math.cos(turn), math.sin(turn)
        rest = stops[k + 2:]
        out.append({'from_map': a['map'], 'to_map': b['map'], 'at': {'x': a['x'], 'y': a['y']},
                    'turn': turn, 'tx': b['x'] - (c * a['x'] - s * a['y']),
                    'ty': b['y'] - (s * a['x'] + c * a['y']),
                    'rest_stops': rest, 'rest_waypoints': stops_to_waypoints(rest)})
    return out


STOP_KEYS = ('id', 'name', 'number', 'type', 'map', 'x', 'y', 'yaw', 'headingSet')


def _plan_out(plan):
    return {'ok': True, 'reason': None,
            'stops': [{k: s.get(k) for k in STOP_KEYS} for s in plan['stops']],
            'legs': [[a['id'], b['id']] for a, b in plan['legs']],
            'robot_leg': plan['robot_leg'], 'length_m': plan['length_m'],
            'waypoints': stops_to_waypoints(plan['stops'])}


def _blocked(reason):
    return {'ok': False, 'reason': reason}


def preview(graph, robot, target_id, grid_for, map_label):
    """Both ways to `target_id`: {robot_at, dest_reason, to, through}.

    graph = {pins, links, alignments}; robot = {map, x, y} (unrounded) or None.
    Each plan is {ok: false, reason} or {ok: true, stops, legs, robot_leg, length_m, waypoints}.
    """
    pins, links = graph.get('pins') or [], graph.get('links') or []
    named = named_pins(pins)
    target = next((p for p in named if p['id'] == target_id), None)
    at = robot_at(robot)
    reason = dest_reason(target, at, grid_for, map_label)
    out = {'robot_at': at, 'dest_reason': reason}
    if reason:
        return {**out, 'through': _blocked(reason), 'to': _blocked(reason)}
    route = plan_route(pins, links, at, target['id'], grid_for, map_label)
    if route['ok']:
        problem = next(filter(None, (pair_problem(a, b, graph.get('alignments'))
                                     for _, a, b in _crossed_pairs(route['stops']))), None)
        if problem:
            route = _blocked(problem)
    direct = direct_plan(reason, target, at, route)
    out['through'] = _plan_out(route) if route['ok'] else _blocked(route['reason'])
    out['to'] = _plan_out(direct) if direct else _blocked(route.get('reason'))
    return out
