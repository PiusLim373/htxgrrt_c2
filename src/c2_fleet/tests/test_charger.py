"""Charger pins: a destination robots can also pass through, so chargers can sit in a row."""

from c2_fleet.pins import display_name
from c2_fleet.planner import graph_path, preview
from test_staging import GRID, M, ids, pin


def row():
    pins = [pin('H', 0, 1, 'home', 0), pin('C1', 1, 1, 'charger', 1),
            pin('C2', 2, 1, 'charger', 2), pin('C3', 3, 1, 'charger', 3)]
    return {'pins': pins, 'links': ['H|C1', 'C1|C2', 'C2|C3'], 'alignments': {}}


def test_charger_is_destination():
    g = row()
    out = preview(g, {'map': M, 'x': 0, 'y': 1}, 'C2', lambda m: GRID, lambda m: m)
    assert out['dest_reason'] is None and out['through']['ok'] is True
    assert out['through']['waypoints'][-1]['type'] == 'charger'


def test_route_passes_through_chargers():
    g = row()
    assert ids(graph_path(g['pins'], g['links'], 'C1', 'C3')) == ['C1', 'C2', 'C3']


def test_charger_default_names():
    pins = [pin('c1', 0, 0, 'charger', 0, label=''), pin('c2', 1, 0, 'charger', 1, label='')]
    assert [display_name(p, pins) for p in pins] == ['Charger 1', 'Charger 2']
