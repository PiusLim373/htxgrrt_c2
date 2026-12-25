"""Counting a mission's flow and checking that it can run."""

from c2_fleet import flow

GRAPH = {'pins': [{'id': 'p1', 'type': 'action', 'map': 'm', 'label': 'Gate', 'order': 0},
                  {'id': 'p2', 'type': 'simple', 'map': 'm', 'order': 0}]}


def wait(i, sec=1):
    return {'id': i, 'type': 'wait', 'p': {'sec': sec}}


def rep(i, times, *blocks):
    return {'id': i, 'type': 'repeat', 'p': {'times': times}, 'blocks': list(blocks)}


def goto(i, pin='p1', name=''):
    return {'id': i, 'type': 'goto', 'p': {'pin': pin, 'pin_name': name, 'mode': 'through',
                                           'on_fail': 'intervene'}}


def test_count_includes_every_lap():
    assert flow.count([wait('a'), rep('r', 2, wait('b'), rep('s', 2, wait('c'))), wait('d')]) == 8


def test_chosen_waypoint_replaces_the_saved_one():
    blocks = [rep('r', 2, goto('g', 'gone', 'Old'))]
    out = flow.with_pins(blocks, {'g': 'p1'}, GRAPH)
    assert out[0]['blocks'][0]['p']['pin'] == 'p1'
    assert out[0]['blocks'][0]['p']['pin_name'] == 'Gate'
    assert blocks[0]['blocks'][0]['p']['pin'] == 'gone'


def test_problems():
    bad = flow.problems([goto('a', 'gone', 'Old'), goto('b', None), goto('c', 'p2'), goto('ok'),
                         rep('r', 1, wait('x')), rep('e', 2), wait('w', 0),
                         {'id': 'q', 'type': 'ask', 'p': {'text': ' '}},
                         {'id': 'v', 'type': 'va', 'p': {'on': True, 'detect': [], 'next': 'report'},
                          'blocks': [{'id': 's', 'type': 'sound', 'p': {
                              'on': True, 'clip': 'siren', 'play': 'until_resolved'}}]},
                         {'id': 't', 'type': 'sound', 'p': {
                             'on': True, 'clip': 'siren', 'play': 'until_resolved'}}], GRAPH)
    assert set(bad) == {'a', 'b', 'c', 'r', 'e', 'w', 'q', 'v', 't'}
    assert bad['a'] == 'Old is no longer on the graph'
