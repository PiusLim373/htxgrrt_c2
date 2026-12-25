"""Planner parity: the Python planner must give what the JS planner gave (goldens written by
src/c2_ui/test/make_planner_golden.mjs from the same fixtures)."""

import json
import math
from pathlib import Path

import numpy as np
import pytest

from c2_fleet.geometry import clearance_at, clearance_from_free
from c2_fleet.pins import display_name, display_number
from c2_fleet.planner import crossings_of, preview

FIXTURES = Path(__file__).parent / 'fixtures' / 'planner'
NAMES = sorted(p.name[:-len('.in.json')] for p in FIXTURES.glob('*.in.json'))


def load(name):
    fx = json.loads((FIXTURES / f'{name}.in.json').read_text())
    golden = json.loads((FIXTURES / f'{name}.golden.json').read_text())
    return fx, golden


def maps_of(fx):
    infos, grids = {}, {}
    for map_id, m in fx['maps'].items():
        free = np.array([[c == '.' for c in row] for row in m['rows']], dtype=bool)
        info = {'map_id': map_id, 'name': m['name'], 'resolution': m['resolution'],
                'origin': {'x': m['origin'][0], 'y': m['origin'][1]},
                'width': free.shape[1], 'height': free.shape[0]}
        infos[map_id] = info
        grids[map_id] = {'grid': clearance_from_free(free), 'info': info}
    count = {}
    for i in infos.values():
        count[i['name']] = count.get(i['name'], 0) + 1

    def label(map_id):
        i = infos.get(map_id)
        if not i:
            return f'{map_id[:8]} (missing)' if map_id else ''
        return f'{i["name"]} ({map_id[:8]})' if count[i['name']] > 1 else i['name']
    return grids.get, label


def approx(a, b, path='', rel=1e-6, abs_=1e-9):
    if isinstance(b, dict):
        assert isinstance(a, dict), path
        assert set(a) == set(b), f'{path}: keys {sorted(a)} != {sorted(b)}'
        for k in b:
            approx(a[k], b[k], f'{path}.{k}', rel, abs_)
    elif isinstance(b, list):
        assert isinstance(a, list) and len(a) == len(b), f'{path}: {a} != {b}'
        for k, (x, y) in enumerate(zip(a, b)):
            approx(x, y, f'{path}[{k}]', rel, abs_)
    elif isinstance(b, (int, float)) and not isinstance(b, bool):
        assert isinstance(a, (int, float)) and math.isclose(a, b, rel_tol=rel, abs_tol=abs_), \
            f'{path}: {a} != {b}'
    else:
        assert a == b, f'{path}: {a!r} != {b!r}'


def plan_view(plan):
    """A preview plan in the golden's shape."""
    if not plan['ok']:
        return {'ok': False, 'reason': plan['reason']}
    leg = plan['robot_leg']
    return {'ok': True, 'reason': None, 'stops': [s['id'] for s in plan['stops']],
            'legs': plan['legs'],
            'robot_leg': {'first': leg[0], 'last': leg[-1]} if leg else None,
            'length_m': plan['length_m'], 'waypoints': plan['waypoints']}


@pytest.mark.parametrize('name', NAMES)
def test_planner_matches_js_golden(name):
    fx, golden = load(name)
    grid_for, label = maps_of(fx)
    graph = fx['graph']
    out = preview(graph, fx['robot'], fx['target_id'], grid_for, label)
    assert out['robot_at'] == golden['robot_at']
    assert out['dest_reason'] == golden['dest_reason']
    approx(plan_view(out['through']), golden['through'], 'through', rel=1e-5)
    approx(plan_view(out['to']), golden['to'], 'to', rel=1e-5)
    crossings = crossings_of(out['through']['stops']) if out['through']['ok'] else []
    got = [{**c, 'rest_stops': [s['id'] for s in c['rest_stops']]} for c in crossings]
    approx(got, golden['crossings'], 'crossings')


@pytest.mark.parametrize('name', NAMES)
def test_names_match_js(name):
    fx, golden = load(name)
    pins = fx['graph']['pins']
    assert {p['id']: [display_name(p, pins), display_number(p, pins)] for p in pins} == \
        golden['names']


# Switch pins as saved -> what the robot is told, on matched, unticked and unmatched maps
@pytest.mark.parametrize('name', ['two_maps_alignment', 'two_maps_match_off', 'two_maps_rotation'])
def test_waypoints_are_the_saved_pins(name):
    fx, _ = load(name)
    grid_for, label = maps_of(fx)
    pins = {p['id']: p for p in fx['graph']['pins']}
    yaw_of = lambda q: 2 * math.atan2(q['z'], q['w'])  # noqa: E731
    starts = [(fx['robot'], 'p2', 'sw_a1', 'sw_b1'),
              ({'map': pins['p2']['map'], 'x': 5.0, 'y': 3.0}, 'home', 'sw_b1', 'sw_a1')]
    for robot, target, here, there in starts:
        out = preview(fx['graph'], robot, target, grid_for, label)
        for mode in ('to', 'through'):
            w, = [w for w in out[mode]['waypoints'] if w['type'] == 'map_switch']
            for pose, pin in ((w['pose'], pins[here]), (w['new_map_pose'], pins[there])):
                assert pose['position'] == {'x': pin['x'], 'y': pin['y'], 'z': 0}
                assert yaw_of(pose['orientation']) == pytest.approx(pin['yaw'])


def test_undecided_pair_off_the_wall_match_blocks_both_ways():
    fx, _ = load('two_maps_undecided')
    grid_for, label = maps_of(fx)
    out = preview(fx['graph'], fx['robot'], 'p2', grid_for, label)
    for mode in ('to', 'through'):
        assert not out[mode]['ok']
        assert out[mode]['reason'].startswith('Map switch 1 and Map switch 2 are ')
        assert 'Auto match' in out[mode]['reason']
    same_map = {**fx['robot'], 'x': 4.0, 'y': 2.5}
    assert preview(fx['graph'], same_map, 'home', grid_for, label)['to']['ok']


@pytest.mark.parametrize('name', NAMES)
def test_clearance_matches_js(name):
    fx, golden = load(name)
    grid_for, _ = maps_of(fx)
    for map_id, want in golden['clearance'].items():
        g = grid_for(map_id)
        assert float(g['grid'].astype(np.float64).sum()) == pytest.approx(want['sum'], rel=1e-6)
        for p in fx['graph']['pins']:
            if p['map'] == map_id:
                assert clearance_at(p, g['grid'], g['info']) == pytest.approx(
                    want['at_pins'][p['id']], rel=1e-6, abs=1e-9)


def test_a_robot_at_a_pin_starts_from_it_among_stray_specks():
    # Map noise around C1 leaves no clear way to it; C2 is a metre away. Both have their own way out
    def p(pid, x, y, t='simple'):
        return {'id': pid, 'type': t, 'map': 'm', 'x': x, 'y': y, 'yaw': 0, 'headingSet': False}
    free = np.ones((300, 500), dtype=bool)
    for dx, dy in ((0, -2), (-1, 1), (-2, 2), (-4, -1), (-3, 0), (6, 0), (-7, -3), (-1, 5)):
        free[150 + dy, 50 + dx] = False
    grid = {'grid': clearance_from_free(free), 'info': {
        'map_id': 'm', 'name': 'm', 'resolution': 0.02, 'origin': {'x': 0, 'y': 0},
        'width': 500, 'height': 300}}
    graph = {'pins': [p('C1', 1.01, 2.99, 'charger'), p('C2', 1.6, 4, 'charger'), p('W', 4, 3),
                      p('A', 8, 3, 'action')], 'links': ['C1|W', 'C2|W', 'W|A']}

    def stops(x, y):
        plan = preview(graph, {'map': 'm', 'x': x, 'y': y, 'yaw': 0}, 'A',
                       lambda _m: grid, str)['through']
        return [s['id'] for s in plan['stops']]
    assert stops(1.07, 3.07) == ['C1', 'W', 'A']
    assert stops(1.6, 3.95) == ['C2', 'W', 'A']
