"""Traffic: robots book the graph's waypoints and links ahead of them, one robot per item.

Pure logic, no I/O: the run executor gives a snapshot of robots and runs, `decide` says what
each run does next. Keys: 'p:<id>' for a pin ('p:<a>+<b>' for a switch pair), 'l:<a>|<b>' for
a link.
"""

import math

from c2_fleet.geometry import way_between
from c2_fleet.pins import display_name, link_key, partner_of, pin_key, yaw_to_quaternion
from c2_fleet.planner import graph_path, stops_to_waypoints

PIN_R = 0.6
LINK_R = 0.6
BOOK_AHEAD_M = 15.0
DETOUR_RATIO = 1.5
FOOT_STEP_M = 0.1
FOOT_WAY = {'max_ratio': 4, 'margin_m': 5, 'cell_m': 0.1}



def _seg_dist(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    n = dx * dx + dy * dy
    t = 0.0 if n == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / n))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


class GraphIndex:
    """The active graph as traffic sees it."""

    def __init__(self, graph):
        raw = list(graph.get('pins') or [])
        self.raw_pins = raw
        self.links = list(graph.get('links') or [])
        self.pins = {p['id']: {**p, 'name': display_name(p, raw)} for p in raw}
        self.staging = [p['id'] for p in raw if p.get('type') == 'staging']
        self._keys = {p['id']: pin_key(raw, p) for p in raw}
        self._segs = []   # (map, key, ax, ay, bx, by)
        for lk in self.links:
            ia, _, ib = lk.partition('|')
            a, b = self.pins.get(ia), self.pins.get(ib)
            if a and b and a['map'] == b['map']:
                self._segs.append((a['map'], link_key(ia, ib), a['x'], a['y'], b['x'], b['y']))

    def key_of_pin(self, pin_id):
        return self._keys.get(pin_id)

    def partner(self, pin_id):
        p = self.pins.get(pin_id)
        return partner_of(self.raw_pins, p) if p else None

    def pins_of(self, key):
        """Pin ids a key stands for (a link: its two ends)."""
        body = key[2:]
        return body.split('+') if key.startswith('p:') else body.split('|')

    def name_of(self, key):
        ids = self.pins_of(key)
        names = [self.pins[i]['name'] if i in self.pins else i for i in ids]
        if key.startswith('l:'):
            return f'link {names[0]}–{names[1]}'
        return names[0]

    def at(self, map_id, x, y):
        """The key a robot at (x, y) on map_id holds: a pin within PIN_R, else a link within
        LINK_R, else None (off the graph)."""
        best = None
        for p in self.pins.values():
            if p['map'] != map_id:
                continue
            d = math.hypot(p['x'] - x, p['y'] - y)
            if d <= PIN_R and (best is None or d < best[0]):
                best = (d, self._keys[p['id']])
        if best:
            return best[1]
        for m, key, ax, ay, bx, by in self._segs:
            if m != map_id:
                continue
            d = _seg_dist(x, y, ax, ay, bx, by)
            if d <= LINK_R and (best is None or d < best[0]):
                best = (d, key)
        return best[1] if best else None


def _crossing(stops, i):
    """Stops i and i+1 are a switch pair crossing over."""
    return (i + 1 < len(stops) and stops[i]['type'] == 'map_switch'
            and stops[i + 1]['type'] == 'map_switch' and stops[i]['map'] != stops[i + 1]['map'])


def route_items(index, stops):
    """The keys a route passes, in order: [{key, stop, len}]. A pin item belongs to its stop; a
    link item to the stop it leads to; a crossing pair is one pin item on its second stop."""
    items = []
    length = 0.0
    i = 0
    while i < len(stops):
        s = stops[i]
        if i > 0:
            p = stops[i - 1]
            length += math.hypot(s['x'] - p['x'], s['y'] - p['y'])
            items.append({'key': link_key(p['id'], s['id']), 'stop': i, 'len': length})
        if _crossing(stops, i):
            items.append({'key': index.key_of_pin(s['id']) or f'p:{s["id"]}', 'stop': i + 1,
                          'len': length})
            i += 2
            continue
        items.append({'key': index.key_of_pin(s['id']) or f'p:{s["id"]}', 'stop': i,
                      'len': length})
        i += 1
    return items


def _first_item(items, from_stop):
    return next((k for k, it in enumerate(items)
                 if it['key'].startswith('p:') and it['stop'] >= from_stop), None)


def next_part(index, stops, from_stop, held_by_others, shared):
    """The next part to book from stop `from_stop` (where the robot is or is headed first).

    {ok: True, to_stop, keys} or {ok: False, key, holder} for the first busy item. A part ends
    on a pin that is not a map switch; when `shared`, at most BOOK_AHEAD_M along the route
    (the first reachable end is always allowed).
    """
    items = route_items(index, stops)
    s = _first_item(items, from_stop)
    if s is None:
        return {'ok': True, 'to_stop': from_stop, 'keys': []}
    limit = items[s]['len'] + BOOK_AHEAD_M
    last = len(stops) - 1
    best, busy = None, None
    for k in range(s, len(items)):
        it = items[k]
        if it['key'] in held_by_others:
            busy = it
            break
        if k == s:
            if it['stop'] == last:
                best = k
            continue
        if not it['key'].startswith('p:') or stops[it['stop']]['type'] == 'map_switch':
            continue
        if shared and it['len'] > limit:
            if best is None:
                best = k
            break
        best = k
    if best is None:
        if busy is None:
            return {'ok': True, 'to_stop': from_stop, 'keys': []}
        return {'ok': False, 'key': busy['key'], 'holder': held_by_others[busy['key']]}
    return {'ok': True, 'to_stop': items[best]['stop'],
            'keys': [it['key'] for it in items[s:best + 1]]}


def end_action_for(run, last_part):
    """What the robot does once a part is done (htxgrrt_msgs/NavigationPlan end_action)."""
    if not last_part:
        return 'wait'
    det = run.get('detour')
    if det and not det.get('parked'):
        # Parked at Staging only to give way: it goes on afterwards
        return 'wait'
    kind = run['stops'][-1].get('type')
    if kind == 'charger':
        return 'charge'
    if run.get('origin') == 'mission':
        # Its next skill follows; C2 clears the wait when the mission ends
        return 'wait'
    if kind == 'staging':
        return 'idle'
    return 'station'


def hold_yaw(stops, j):
    """Heading from stop j to the next one; None at the route's end."""
    if j >= len(stops) - 1:
        return None
    a, b = stops[j], stops[j + 1]
    return math.atan2(b['y'] - a['y'], b['x'] - a['x'])


def part_waypoints(stops, i, j):
    """(waypoints for stops i..j, wp_stops). A part that stops short of the route's end ends
    facing the next stop. wp_stops[k] = the last stop waypoint k covers."""
    part = stops[i:j + 1]
    wps = stops_to_waypoints(part)
    wp_stops = []
    k = 0
    while k < len(part):
        if _crossing(part, k):
            wp_stops.append(i + k + 1)
            k += 2
        else:
            wp_stops.append(i + k)
            k += 1
    yaw = hold_yaw(stops, j)
    if yaw is not None and wps:
        wps[-1]['pose'] = {**wps[-1]['pose'], 'orientation': yaw_to_quaternion(yaw)}
    return wps, wp_stops


# -- deciding ----------------------------------------------------------------------------

def _from_stop(run):
    return max(run['stop_index'] - 1, 0)


def _remaining_keys(index, run):
    """Keys a run still needs, from where its robot is to its end."""
    if run['mode'] == 'to':
        return set((run.get('footprint') or [])[run.get('foot_index') or 0:])
    if run['driving']:
        start = run['stop_index']
        return {it['key'] for it in route_items(index, run['stops']) if it['stop'] >= start}
    start = _from_stop(run)
    return {it['key'] for it in route_items(index, run['stops']) if it['stop'] >= start}


def _booked_keys(index, run):
    """Keys a driving run holds: its sent part, from the link into its next stop on."""
    if run['mode'] == 'to':
        return list((run.get('footprint') or [])[run.get('foot_index') or 0:])
    lo, hi = run['stop_index'], run['part_to']
    if hi is None:
        return []
    return [it['key'] for it in route_items(index, run['stops']) if lo <= it['stop'] <= hi]


def _route_len(stops):
    return sum(math.hypot(b['x'] - a['x'], b['y'] - a['y'])
               for a, b in zip(stops, stops[1:]) if a['map'] == b['map'])


def _holder_text(holder, robots, runs):
    r = robots.get(holder)
    if r is not None and not r.get('online'):
        return f'{holder}, offline'
    if holder in runs:
        return holder
    why = r.get('why') if r is not None else None
    return f'{holder}, {why}' if why else f'{holder}, idle'


def _pin_of_key(index, key, robot):
    """A pin to start a path from for a robot holding `key`: the pin, or a link's nearer end."""
    ids = [i for i in index.pins_of(key) if i in index.pins]
    if not ids:
        return None
    if key.startswith('p:') or robot is None:
        return ids[0]
    return min(ids, key=lambda i: math.hypot(index.pins[i]['x'] - robot['x'],
                                             index.pins[i]['y'] - robot['y']))


def _nearest_staging(index, from_id, held, me):
    """(pin_id, path) to the nearest Staging pin nobody holds, keeping out of others' keys."""
    blocked = {k for k, h in held.items() if h != me}
    best = None
    for sid in index.staging:
        if sid == from_id or index.key_of_pin(sid) in held:
            continue
        path = graph_path(index.raw_pins, index.links, from_id, sid, blocked)
        if path and (best is None or path['length_m'] < best[1]['length_m']):
            best = (sid, path)
    return best


def _cycles(waits):
    """Cycles in the wait-for map (each waiter waits on one holder)."""
    seen, out = set(), []
    for start in waits:
        if start in seen:
            continue
        trail, node = [], start
        while node in waits and node not in seen and node not in trail:
            trail.append(node)
            node = waits[node]
        if node in trail:
            out.append(trail[trail.index(node):])
        seen.update(trail)
    return out


def decide(index, robots, runs):
    """What each run does next. See the module doc and the design for the rules.

    robots: [{robot_id, map, x, y, online, free, why}] (why: None when free, else the reason);
    runs: [{robot_id, priority, created_at, mode, stops, stop_index, part_to, driving, footprint,
    foot_index, detour}].
    """
    robots = {r['robot_id']: r for r in robots}
    runs = {r['robot_id']: r for r in runs}
    held = {}
    for rid, r in sorted(robots.items()):
        if r.get('map') is None or r.get('x') is None:
            continue
        key = index.at(r['map'], r['x'], r['y'])
        if key and key not in held:
            held[key] = rid
    for rid, run in sorted(runs.items()):
        if run['driving']:
            for key in _booked_keys(index, run):
                held.setdefault(key, rid)

    remaining = {rid: _remaining_keys(index, run) for rid, run in runs.items()}
    out = {'held': held, 'runs': {}, 'idle_moves': [], 'standoffs': []}
    waits = {}       # waiter -> holder
    wait_key = {}
    parked_on = {}   # parked run -> (idle holder, key) still on its way back
    queue = sorted((run for run in runs.values() if not run['driving']),
                   key=lambda r: (-r['priority'], r['created_at'], r['robot_id']))
    for rid, run in runs.items():
        if run['driving']:
            out['runs'][rid] = {'kind': 'drive'}

    for run in queue:
        rid = run['robot_id']
        others = {k: h for k, h in held.items() if h != rid}
        detour = run.get('detour')
        if detour and detour.get('parked'):
            d = _parked(index, run, runs, remaining, held)
            out['runs'][rid] = d
            if d.get('holder') and d['holder'] not in runs:
                parked_on[rid] = (d['holder'], d['key'])
            continue
        if run['mode'] == 'to':
            keys = (run.get('footprint') or [])[run.get('foot_index') or 0:]
            busy = next((k for k in keys if k in others), None)
            if busy is None:
                for k in keys:
                    held.setdefault(k, rid)
                out['runs'][rid] = {'kind': 'send_all'}
                continue
            waits[rid], wait_key[rid] = others[busy], busy
            continue
        shared = any(remaining[rid] & remaining[o] for o in runs if o != rid)
        part = next_part(index, run['stops'], _from_stop(run), others, shared)
        if part['ok']:
            for k in part['keys']:
                held.setdefault(k, rid)
            out['runs'][rid] = {'kind': 'send', 'to_stop': part['to_stop']}
            continue
        stops = run['stops']
        cur = stops[_from_stop(run)]['id']
        alt = graph_path(index.raw_pins, index.links, cur, stops[-1]['id'], set(others))
        if alt and [s['id'] for s in alt['stops']] != [s['id'] for s in stops[_from_stop(run):]] \
                and alt['length_m'] <= DETOUR_RATIO * _route_len(stops[_from_stop(run):]):
            out['runs'][rid] = {'kind': 'detour', 'stops': alt['stops']}
            continue
        waits[rid], wait_key[rid] = part['holder'], part['key']

    for rid, holder in waits.items():
        out['runs'][rid] = {'kind': 'wait', 'key': wait_key[rid], 'holder': holder,
                            'text': f'Waiting for {index.name_of(wait_key[rid])} '
                                    f'(held by {_holder_text(holder, robots, runs)})'}

    def staging_for(rid):
        run = runs[rid]
        if run['mode'] != 'to':
            start = run['stops'][_from_stop(run)]['id']
        else:
            r = robots.get(rid) or {}
            key = index.at(r.get('map'), r.get('x'), r.get('y')) if r.get('map') else None
            start = _pin_of_key(index, key, r) if key else None
        return _nearest_staging(index, start, held, rid) if start else None

    def give_way(rid, found, to):
        out['runs'][rid] = {'kind': 'yield', 'pin_id': found[0], 'stops': found[1]['stops'],
                            'yielded_to': sorted(to)}
        held.setdefault(index.key_of_pin(found[0]), rid)

    for cycle in _cycles(waits):
        # Lowest priority gives way first, then the latest request, then the highest id; the
        # next in line does when the first can reach no free Staging pin
        rank = {r: (runs[r]['priority'], -runs[r]['created_at']) for r in cycle}
        order = sorted(sorted(cycle, reverse=True), key=lambda r: rank[r])
        for rid in order:
            found = staging_for(rid)
            if found:
                give_way(rid, found, [r for r in cycle if r != rid])
                break
        else:
            out['standoffs'].append(cycle)

    moved = set()
    blocked = [(rid, h, wait_key[rid]) for rid, h in waits.items()] + \
        [(rid, h, k) for rid, (h, k) in parked_on.items()]
    for rid, holder, key in blocked:
        if holder in runs or holder in moved or out['runs'][rid]['kind'] != 'wait':
            continue
        r = robots.get(holder)
        if r is None or not r.get('online') or not r.get('free'):
            continue
        start = _pin_of_key(index, key, r)
        found = _nearest_staging(index, start, held, holder) if start else None
        if found:
            moved.add(holder)
            held.setdefault(index.key_of_pin(found[0]), holder)
            out['idle_moves'].append({'robot_id': holder, 'pin_id': found[0], 'for': rid})
        elif rid not in parked_on:
            # The idle robot is boxed in. Robots on the move clear on their own: wait. Else
            # the waiter gives way, but only when that frees a Staging pin for the idle robot.
            moving = {r for r, d in out['runs'].items() if d['kind'] != 'wait'}
            settled = {k: h for k, h in held.items() if h not in moving}
            if _nearest_staging(index, start, settled, holder):
                continue
            mine = staging_for(rid)
            after = {k: h for k, h in settled.items() if h != rid}
            if mine:
                after[index.key_of_pin(mine[0])] = rid
            if mine and _nearest_staging(index, start, after, holder):
                give_way(rid, mine, [holder])
            else:
                out['runs'][rid]['text'] = out['runs'][rid]['text'][:-1] + ', no free Staging)'
    return out


def _parked(index, run, runs, remaining, held):
    """A run parked at Staging: resume once the robots it gave way to no longer need its way
    back, nor stand on it. A wait names an idle robot standing on it, so C2 can move it."""
    detour = run['detour']
    here = run['stops'][-1]['id']
    back = graph_path(index.raw_pins, index.links, here, detour['target_id'])
    need = [it['key'] for it in route_items(index, back['stops'])] if back else []
    still, key, holder = [], None, None
    for r in sorted(detour['yielded_to']):
        on = next((k for k in need if held.get(k) == r), None)
        if (r in runs and remaining[r] & set(need)) or on:
            still.append(r)
            if on and r not in runs and holder is None:
                key, holder = on, r
    if still:
        return {'kind': 'wait', 'key': key, 'holder': holder,
                'text': f'Giving way to {", ".join(still)} at {index.pins[here]["name"]}'}
    return {'kind': 'resume'}


# -- Go to footprints ----------------------------------------------------------------------

def _densify(path, step=FOOT_STEP_M):
    out = []
    for a, b in zip(path, path[1:]):
        n = max(1, math.ceil(math.hypot(b['x'] - a['x'], b['y'] - a['y']) / step))
        out += [(a['x'] + (b['x'] - a['x']) * t / n, a['y'] + (b['y'] - a['y']) * t / n)
                for t in range(n)]
    if path:
        out.append((path[-1]['x'], path[-1]['y']))
    return out


def _graph_leg(index, start, end):
    """Keys of the graph route from the pin nearest `start` to pin `end` (no way on the map)."""
    near = [p for p in index.pins.values() if p['map'] == start['map']]
    if not near:
        return [index.key_of_pin(end['id'])]
    first = min(near, key=lambda p: math.hypot(p['x'] - start['x'], p['y'] - start['y']))
    path = graph_path(index.raw_pins, index.links, first['id'], end['id'])
    if not path:
        return [index.key_of_pin(end['id'])]
    return [it['key'] for it in route_items(index, path['stops'])]


def footprint(index, robot, stops, grid_for):
    """Ordered keys a Go to route crosses: C2's own guess of each map leg, snapped to the graph.
    `stops` are the Go to plan's stops (map switches and the target)."""
    legs = []
    start = {'map': robot['map'], 'x': robot['x'], 'y': robot['y']}
    i = 0
    while i < len(stops):
        s = stops[i]
        legs.append((start, s))
        if _crossing(stops, i):
            start = stops[i + 1]
            i += 2
        else:
            start = s
            i += 1
    keys = []
    for a, b in legs:
        g = grid_for(a['map'])
        way = way_between(a, b, g['grid'], g['info'], **FOOT_WAY) if g else None
        if way:
            leg = [index.at(a['map'], x, y) for x, y in _densify(way['path'])]
        else:
            leg = _graph_leg(index, a, b)
        leg.append(index.key_of_pin(b['id']))
        for k in leg:
            if k and k not in keys:
                keys.append(k)
    return keys


def foot_progress(index, fp, pose, foot_index):
    """How many footprint keys the robot has passed: never goes backwards."""
    key = index.at(pose['map'], pose['x'], pose['y'])
    if key in fp[foot_index:]:
        return fp.index(key, foot_index)
    return foot_index
