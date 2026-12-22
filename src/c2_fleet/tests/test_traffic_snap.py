"""Traffic resources: where a robot is on the graph, and what a route passes."""

from c2_fleet.traffic import GraphIndex, route_items


def pin(pid, x, y, ptype='simple', m='m1', **kw):
    return {'id': pid, 'type': ptype, 'map': m, 'x': x, 'y': y, 'yaw': 0, 'headingSet': False,
            'label': pid, 'order': 0, **kw}


PINS = [pin('A', 0, 0), pin('B', 4, 0), pin('C', 4, 3),
        pin('X', 8, 0, 'map_switch', pair='Xp'), pin('Xp', 1, 1, 'map_switch', m='m2', pair='X')]
LINKS = ['A|B', 'B|C', 'B|X']
IDX = GraphIndex({'pins': PINS, 'links': LINKS})


def test_on_pin():
    assert IDX.at('m1', 4.3, 0.2) == 'p:B'


def test_on_link_middle():
    assert IDX.at('m1', 2, 0.4) == 'l:A|B'


def test_off_graph_beyond_threshold():
    assert IDX.at('m1', 2, 0.8) is None


def test_other_map_ignored():
    assert IDX.at('m2', 2, 0) is None


def test_pin_wins_over_link():
    assert IDX.at('m1', 0.05, 0) == 'p:A'


def test_pair_is_one_key():
    assert IDX.at('m1', 8, 0) == IDX.at('m2', 1, 1) == 'p:X+Xp'


def test_route_items_order_and_lengths():
    stops = [IDX.pins[k] for k in ('A', 'B', 'X', 'Xp')]
    items = route_items(IDX, stops)
    assert [i['key'] for i in items] == ['p:A', 'l:A|B', 'p:B', 'l:B|X', 'p:X+Xp']
    assert [i['len'] for i in items] == [0, 4, 4, 8, 8]
    assert [i['stop'] for i in items] == [0, 1, 1, 2, 3]


def test_route_items_take_plan_stop_dicts():
    # Run stops carry no pair: the index knows it
    stops = [{k: IDX.pins[i][k] for k in ('id', 'type', 'map', 'x', 'y')} for i in ('B', 'X', 'Xp')]
    assert [i['key'] for i in route_items(IDX, stops)] == ['p:B', 'l:B|X', 'p:X+Xp']
