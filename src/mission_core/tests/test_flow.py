"""Walking a mission's flow."""

from mission_core import flow


def wait(i):
    return {'id': i, 'type': 'wait', 'p': {'sec': 1}}


def rep(i, times, *blocks):
    return {'id': i, 'type': 'repeat', 'p': {'times': times}, 'blocks': list(blocks)}


def order(blocks):
    laps, out = {}, []
    b = flow.first(blocks, laps)
    while b:
        out.append(b['id'])
        b, _ = flow.after(blocks, b['id'], laps)
    return out


def test_walks_in_order_with_nested_repeats():
    blocks = [wait('a'), rep('r', 2, wait('b'), rep('s', 2, wait('c'))), wait('d')]
    assert order(blocks) == ['a', 'b', 'c', 'c', 'b', 'c', 'c', 'd']


def test_new_lap_is_reported_and_inner_laps_restart():
    blocks = [rep('r', 2, rep('s', 2, wait('c')), wait('d'))]
    laps = {}
    flow.first(blocks, laps)
    assert laps == {'r': 1, 's': 1}
    b, again = flow.after(blocks, 'c', laps)
    assert (b['id'], again, laps['s']) == ('c', ['s'], 2)
    b, again = flow.after(blocks, 'c', laps)
    assert (b['id'], again) == ('d', [])
    b, again = flow.after(blocks, 'd', laps)
    assert (b['id'], again, laps) == ('c', ['r'], {'r': 2, 's': 1})


def test_empty_flow_and_anomaly_lane_is_not_walked():
    assert order([]) == []
    va = {'id': 'v', 'type': 'va', 'p': {'on': True, 'detect': ['fire'], 'next': 'report'},
          'blocks': [wait('x')]}
    assert order([va, wait('a')]) == ['v', 'a']
