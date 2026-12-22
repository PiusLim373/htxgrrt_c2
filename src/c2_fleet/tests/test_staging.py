"""Staging pins: a destination and a start, never a place a route passes through."""

import numpy as np

from c2_fleet.geometry import clearance_from_free
from c2_fleet.pins import display_name, link_key, pin_key
from c2_fleet.planner import graph_path, preview

M = 'm1'


def open_grid(w=200, h=100, res=0.05):
    free = np.ones((h, w), dtype=bool)
    info = {'map_id': M, 'name': 'm', 'resolution': res, 'origin': {'x': 0, 'y': 0},
            'width': w, 'height': h}
    return {'grid': clearance_from_free(free), 'info': info}


GRID = open_grid()


def pin(pid, x, y, ptype='simple', order=0, **kw):
    return {'id': pid, 'type': ptype, 'map': M, 'x': x, 'y': y, 'yaw': 0, 'headingSet': False,
            'label': pid, 'order': order, **kw}


def graph():
    pins = [pin('A', 1, 1, 'home', 0), pin('S', 3, 1, 'staging', 1), pin('B', 5, 1, 'action', 2),
            pin('C', 3, 3, 'simple', 3)]
    links = ['A|S', 'S|B', 'A|C', 'C|B']
    return {'pins': pins, 'links': links, 'alignments': {}}


def ids(path):
    return [p['id'] for p in path['stops']]


def test_route_never_passes_through_staging():
    g = graph()
    assert ids(graph_path(g['pins'], g['links'], 'A', 'B')) == ['A', 'C', 'B']


def test_staging_is_a_destination():
    g = graph()
    out = preview(g, {'map': M, 'x': 1, 'y': 1}, 'S', lambda m: GRID, lambda m: m)
    assert out['dest_reason'] is None
    assert out['through']['ok'] is True
    assert [s['id'] for s in out['through']['stops']] == ['A', 'S']
    assert out['through']['waypoints'][-1]['type'] == 'staging'


def test_route_can_start_at_staging():
    g = graph()
    out = preview(g, {'map': M, 'x': 3, 'y': 1}, 'B', lambda m: GRID, lambda m: m)
    assert out['through']['ok'] is True
    assert out['through']['stops'][0]['id'] == 'S'


def test_blocked_keys_are_avoided():
    g = graph()
    assert graph_path(g['pins'], g['links'], 'A', 'B', blocked={link_key('A', 'C')}) is None
    assert graph_path(g['pins'], g['links'], 'A', 'B', blocked={pin_key(g['pins'], g['pins'][3])}) \
        is None


def test_staging_default_name():
    pins = [pin('s1', 0, 0, 'staging', 0, label=''), pin('s2', 1, 0, 'staging', 1, label='')]
    assert [display_name(p, pins) for p in pins] == ['Staging 1', 'Staging 2']


def test_pair_key_and_link_key():
    a = pin('X', 0, 0, 'map_switch', pair='Y')
    b = {**pin('Y', 0, 0, 'map_switch', pair='X'), 'map': 'm2'}
    assert pin_key([a, b], a) == pin_key([a, b], b) == 'p:X+Y'
    assert pin_key([a, b], pin('Q', 0, 0)) == 'p:Q'
    assert link_key('B', 'A') == link_key('A', 'B') == 'l:A|B'
