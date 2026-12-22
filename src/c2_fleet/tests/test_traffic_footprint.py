"""Go to: what C2 books from its own guess of the robot's path."""

import numpy as np

from c2_fleet.geometry import clearance_from_free
from c2_fleet.traffic import GraphIndex, foot_progress, footprint

M = 'm1'
RES = 0.05


def grid(free):
    h, w = free.shape
    info = {'map_id': M, 'name': 'm', 'resolution': RES, 'origin': {'x': 0, 'y': 0},
            'width': w, 'height': h}
    return {'grid': clearance_from_free(free), 'info': info}


def rows_of(y0, y1, h=100):
    """Image rows covering world y0..y1 (rows count down from the top)."""
    return slice(int(h - y1 / RES), int(h - y0 / RES))


def wall(gap):
    free = np.ones((100, 200), dtype=bool)
    free[rows_of(0, 3.5 if gap else 5.0), 98:102] = False
    return grid(free)


def pin(pid, x, y, ptype='simple'):
    return {'id': pid, 'type': ptype, 'map': M, 'x': x, 'y': y, 'yaw': 0, 'headingSet': False,
            'label': pid, 'order': 0}


def test_straight_footprint_crosses_link():
    pins = [pin('A', 2, 1), pin('B', 2, 4), pin('T', 4, 2.5, 'action')]
    idx = GraphIndex({'pins': pins, 'links': ['A|B']})
    g = grid(np.ones((100, 200), dtype=bool))
    fp = footprint(idx, {'map': M, 'x': 0.5, 'y': 2.5}, [idx.pins['T']], lambda m: g)
    assert fp == ['l:A|B', 'p:T']


def test_curved_footprint_around_wall():
    pins = [pin('W', 5, 4.2), pin('T', 7, 1, 'action')]
    idx = GraphIndex({'pins': pins, 'links': []})
    g = wall(gap=True)
    fp = footprint(idx, {'map': M, 'x': 3, 'y': 1}, [idx.pins['T']], lambda m: g)
    assert fp == ['p:W', 'p:T']


def test_fallback_to_graph_when_no_way():
    pins = [pin('Q', 3, 1), pin('R', 7, 1, 'action')]
    idx = GraphIndex({'pins': pins, 'links': ['Q|R']})
    g = wall(gap=False)
    fp = footprint(idx, {'map': M, 'x': 3.2, 'y': 1}, [idx.pins['R']], lambda m: g)
    assert fp == ['p:Q', 'l:Q|R', 'p:R']


def test_progress_monotonic():
    pins = [pin('A', 0, 0), pin('B', 4, 0), pin('C', 8, 0)]
    idx = GraphIndex({'pins': pins, 'links': ['A|B', 'B|C']})
    fp = ['p:A', 'l:A|B', 'p:B', 'l:B|C', 'p:C']
    assert foot_progress(idx, fp, {'map': M, 'x': 4, 'y': 0}, 0) == 2
    assert foot_progress(idx, fp, {'map': M, 'x': 0, 'y': 0}, 2) == 2
    assert foot_progress(idx, fp, {'map': M, 'x': 6, 'y': 3}, 2) == 2
    assert foot_progress(idx, fp, {'map': M, 'x': 6, 'y': 0.1}, 2) == 3
