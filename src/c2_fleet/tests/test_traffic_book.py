"""Booking the next part of a route, and the navplan sent for it."""

import math

from c2_fleet.traffic import GraphIndex, hold_yaw, next_part, part_waypoints


def pin(pid, x, y, ptype='simple', m='m1', **kw):
    return {'id': pid, 'type': ptype, 'map': m, 'x': x, 'y': y, 'yaw': 0, 'headingSet': False,
            'label': pid, 'order': 0, **kw}


def chain(n=8, step=5.0):
    """P0..P{n-1} along x, step apart, P{n-1} a POI."""
    pins = [pin(f'P{i}', i * step, 0, 'action' if i == n - 1 else 'simple') for i in range(n)]
    links = [f'P{i}|P{i + 1}' for i in range(n - 1)]
    idx = GraphIndex({'pins': pins, 'links': links})
    return idx, [idx.pins[p['id']] for p in pins]


def switch_chain():
    """A(0) B(5) X(10)=switch to m2 at Xp(0) C(8 on m2) D(14 on m2, POI): C lies past the cap
    from A, inside it from B."""
    pins = [pin('A', 0, 0), pin('B', 5, 0), pin('X', 10, 0, 'map_switch', pair='Xp'),
            pin('Xp', 0, 0, 'map_switch', m='m2', pair='X'), pin('C', 8, 0, m='m2'),
            pin('D', 14, 0, 'action', m='m2')]
    links = ['A|B', 'B|X', 'Xp|C', 'C|D']
    idx = GraphIndex({'pins': pins, 'links': links})
    return idx, [idx.pins[i] for i in ('A', 'B', 'X', 'Xp', 'C', 'D')]


def test_unshared_books_to_the_end():
    idx, stops = chain()
    out = next_part(idx, stops, 0, {}, shared=False)
    assert out['ok'] and out['to_stop'] == 7
    assert out['keys'][0] == 'p:P0' and out['keys'][-1] == 'p:P7'


def test_shared_caps_at_book_ahead():
    idx, stops = chain()
    assert next_part(idx, stops, 0, {}, shared=True)['to_stop'] == 3


def test_cap_counts_from_where_the_robot_is():
    idx, stops = chain()
    assert next_part(idx, stops, 2, {}, shared=True)['to_stop'] == 5


def test_long_first_link_taken_whole():
    idx, stops = chain(step=20.0)
    assert next_part(idx, stops, 0, {}, shared=True)['to_stop'] == 1


def test_stops_before_held_item():
    idx, stops = chain()
    assert next_part(idx, stops, 0, {'l:P2|P3': 'r2'}, shared=False)['to_stop'] == 2
    assert next_part(idx, stops, 0, {'p:P1': 'r2'}, shared=False) == \
        {'ok': False, 'key': 'p:P1', 'holder': 'r2'}


def test_own_start_pin_held_by_another_fails():
    idx, stops = chain()
    assert next_part(idx, stops, 0, {'p:P0': 'r2'}, shared=False)['ok'] is False


def test_never_ends_on_a_switch_pin():
    idx, stops = switch_chain()
    # Held C: the farthest pin before it is the pair, so back off to B
    assert next_part(idx, stops, 0, {'p:C': 'r2'}, shared=False)['to_stop'] == 1
    # The cap falls between the pair and C: B is the end
    assert next_part(idx, stops, 0, {}, shared=True)['to_stop'] == 1
    # From B the pair and C are free: cross to C
    out = next_part(idx, stops, 1, {}, shared=True)
    assert out['to_stop'] == 4 and 'p:X+Xp' in out['keys']


def test_hold_yaw_faces_next_stop():
    _, stops = chain()
    assert hold_yaw(stops, 2) == 0.0
    assert hold_yaw(stops, 7) is None
    s = [{**stops[0]}, {**stops[1], 'x': 0, 'y': 5}]
    assert math.isclose(hold_yaw(s, 0), math.pi / 2)


def test_part_ends_facing_next_stop():
    _, stops = chain()
    stops = [{**s, 'yaw': 1.0} for s in stops]
    wps, _ = part_waypoints(stops, 1, 3)
    q = wps[-1]['pose']['orientation']
    assert math.isclose(2 * math.atan2(q['z'], q['w']), 0.0, abs_tol=1e-9)
    assert [w['name'] for w in wps] == ['P1', 'P2', 'P3']


def test_route_end_keeps_its_own_heading():
    _, stops = chain()
    stops[-1] = {**stops[-1], 'yaw': 1.0, 'headingSet': True}
    wps, _ = part_waypoints(stops, 5, 7)
    q = wps[-1]['pose']['orientation']
    assert math.isclose(2 * math.atan2(q['z'], q['w']), 1.0)


def test_wp_stops_maps_crossings():
    _, stops = switch_chain()
    wps, wp_stops = part_waypoints(stops, 1, 5)
    assert [w['type'] for w in wps] == ['simple', 'map_switch', 'simple', 'poi']
    assert wp_stops == [1, 3, 4, 5]
