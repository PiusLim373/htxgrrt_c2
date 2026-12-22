"""Who goes next: priority, waiting, standoffs, Staging, idle robots in the way, detours."""

import pytest

from c2_fleet.traffic import GraphIndex, decide


def pin(pid, x, y, ptype='simple', **kw):
    return {'id': pid, 'type': ptype, 'map': 'm1', 'x': x, 'y': y, 'yaw': 0, 'headingSet': False,
            'label': pid, 'order': 0, **kw}


def bay(staging=True):
    """Three Homes, one exit E, a corridor E-K1-K2-T, two POIs past T, Staging pockets."""
    pins = [pin('H1', 0, 0, 'home'), pin('H2', 0, 2, 'home'), pin('H3', 0, 4, 'home'),
            pin('E', 3, 2), pin('K1', 8, 2), pin('K2', 13, 2), pin('T', 18, 2),
            pin('P1', 22, 0, 'action'), pin('P2', 22, 4, 'action')]
    links = ['H1|E', 'H2|E', 'H3|E', 'E|K1', 'K1|K2', 'K2|T', 'T|P1', 'T|P2']
    if staging:
        pins += [pin('S1', 8, 4, 'staging'), pin('S2', 13, 0, 'staging')]
        links += ['K1|S1', 'K2|S2']
    return GraphIndex({'pins': pins, 'links': links})


def robot(rid, idx, at, free=True, online=True, why=None):
    if isinstance(at, str):
        p = idx.pins[at]
        x, y = p['x'], p['y']
    else:
        x, y = at
    if why is None and not free:
        why = 'paused' if online else 'offline'
    return {'robot_id': rid, 'map': 'm1', 'x': x, 'y': y, 'online': online, 'free': free,
            'why': why}


def run(rid, idx, ids, priority=50, created_at=1.0, mode='through', stop_index=0, part_to=None,
        driving=False, footprint=None, foot_index=0, detour=None):
    return {'robot_id': rid, 'priority': priority, 'created_at': created_at, 'mode': mode,
            'stops': [idx.pins[i] for i in ids], 'stop_index': stop_index, 'part_to': part_to,
            'driving': driving, 'footprint': footprint, 'foot_index': foot_index,
            'detour': detour}


ROUTE = {'r1': ['H1', 'E', 'K1', 'K2', 'T', 'P1'], 'r2': ['H2', 'E', 'K1', 'K2', 'T', 'P2'],
         'r3': ['H3', 'E', 'K1', 'K2', 'T', 'P1']}


def three(prio=(50, 50, 50), times=(1.0, 2.0, 3.0)):
    idx = bay()
    robots = [robot(r, idx, ROUTE[r][0]) for r in ('r1', 'r2', 'r3')]
    runs = [run(r, idx, ROUTE[r], priority=p, created_at=t)
            for r, p, t in zip(('r1', 'r2', 'r3'), prio, times)]
    return idx, robots, runs


def test_three_robots_one_exit():
    out = decide(*three())
    d = out['runs']
    assert d['r1']['kind'] == 'send' and d['r1']['to_stop'] == 3
    for r in ('r2', 'r3'):
        assert d[r]['kind'] == 'wait'
        assert d[r]['text'] == 'Waiting for E (held by r1)'
    assert out['held']['p:E'] == 'r1'


def test_priority_beats_earlier_request():
    d = decide(*three(prio=(50, 50, 80)))['runs']
    assert d['r3']['kind'] == 'send'
    assert d['r1']['kind'] == 'wait' and 'r3' in d['r1']['text']


def test_tie_breaks_by_robot_id():
    d = decide(*three(times=(1.0, 1.0, 1.0)))['runs']
    assert d['r1']['kind'] == 'send'


def test_unshared_route_books_to_the_end():
    idx = bay()
    out = decide(idx, [robot('r1', idx, 'H1')], [run('r1', idx, ROUTE['r1'])])
    assert out['runs']['r1'] == {'kind': 'send', 'to_stop': 5}


def head_on(prio=(60, 50), staging=True):
    idx = bay(staging)
    robots = [robot('r1', idx, 'K1'), robot('r2', idx, 'K2')]
    runs = [run('r1', idx, ['K1', 'K2', 'T', 'P1'], priority=prio[0], stop_index=1),
            run('r2', idx, ['K2', 'K1', 'E', 'H2'], priority=prio[1], stop_index=1)]
    return idx, robots, runs


def test_head_on_standoff_lowest_priority_yields():
    out = decide(*head_on())
    d = out['runs']
    assert d['r1']['kind'] == 'wait'
    assert d['r2']['kind'] == 'yield' and d['r2']['pin_id'] == 'S2'
    assert [s['id'] for s in d['r2']['stops']] == ['K2', 'S2']
    assert d['r2']['yielded_to'] == ['r1']
    assert out['standoffs'] == []


def test_standoff_without_staging_is_reported():
    out = decide(*head_on(staging=False))
    assert out['runs']['r1']['kind'] == 'wait' and out['runs']['r2']['kind'] == 'wait'
    assert sorted(out['standoffs'][0]) == ['r1', 'r2']


def blocked_by_idle(free):
    idx = bay()
    robots = [robot('r1', idx, 'E'), robot('r2', idx, 'K1', free=free)]
    runs = [run('r1', idx, ['E', 'K1', 'K2', 'T', 'P1'], stop_index=1)]
    return decide(idx, robots, runs)


def test_idle_free_robot_moved_to_staging():
    out = blocked_by_idle(True)
    assert out['runs']['r1']['text'] == 'Waiting for K1 (held by r2, idle)'
    assert out['idle_moves'] == [{'robot_id': 'r2', 'pin_id': 'S1', 'for': 'r1'}]


def test_idle_paused_robot_not_moved():
    out = blocked_by_idle(False)
    assert out['runs']['r1']['text'] == 'Waiting for K1 (held by r2, paused)'
    assert out['idle_moves'] == []


def test_offline_holder_named():
    idx = bay()
    out = decide(idx, [robot('r1', idx, 'E'), robot('r2', idx, 'K1', free=False, online=False)],
                 [run('r1', idx, ['E', 'K1', 'K2'], stop_index=1)])
    assert out['runs']['r1']['text'] == 'Waiting for K1 (held by r2, offline)'


def test_off_graph_robot_blocks_nothing():
    idx = bay()
    out = decide(idx, [robot('r1', idx, 'H1'), robot('r2', idx, (10, 3.0), free=False)],
                 [run('r1', idx, ROUTE['r1'])])
    assert out['runs']['r1']['kind'] == 'send'


def detour_graph(dy):
    pins = [pin('A', 0, 0), pin('B', 5, 0), pin('C', 10, 0, 'action'), pin('D', 5, dy)]
    return GraphIndex({'pins': pins, 'links': ['A|B', 'B|C', 'A|D', 'D|C']})


def test_detour_taken_when_short_enough():
    idx = detour_graph(3)
    out = decide(idx, [robot('r1', idx, 'A'), robot('r2', idx, 'B', free=False)],
                 [run('r1', idx, ['A', 'B', 'C'])])
    d = out['runs']['r1']
    assert d['kind'] == 'detour' and [s['id'] for s in d['stops']] == ['A', 'D', 'C']


def test_detour_refused_when_too_long():
    idx = detour_graph(8)
    out = decide(idx, [robot('r1', idx, 'A'), robot('r2', idx, 'B', free=False)],
                 [run('r1', idx, ['A', 'B', 'C'])])
    assert out['runs']['r1']['kind'] == 'wait'


def test_go_to_waits_until_footprint_free():
    idx = bay()
    fp = ['p:E', 'l:E|K1', 'p:K1', 'l:K1|K2', 'p:K2']
    runs = [run('r1', idx, ['K2'], mode='to', footprint=fp)]
    out = decide(idx, [robot('r1', idx, 'E'), robot('r2', idx, 'K1', free=False)], runs)
    assert out['runs']['r1']['kind'] == 'wait' and 'K1' in out['runs']['r1']['text']
    out = decide(idx, [robot('r1', idx, 'E')], runs)
    assert out['runs']['r1']['kind'] == 'send_all'
    assert out['held']['l:K1|K2'] == 'r1'


def test_go_to_driving_holds_rest_of_footprint():
    idx = bay()
    fp = ['p:E', 'l:E|K1', 'p:K1', 'l:K1|K2', 'p:K2']
    runs = [run('r1', idx, ['K2'], mode='to', footprint=fp, foot_index=2, driving=True)]
    held = decide(idx, [robot('r1', idx, 'K1')], runs)['held']
    assert 'p:E' not in held and held['p:K2'] == 'r1'


def parked(r1_ids):
    idx = bay()
    detour = {'pin_id': 'S2', 'yielded_to': ['r1'], 'parked': True, 'target_id': 'H2'}
    robots = [robot('r2', idx, 'S2'), robot('r1', idx, r1_ids[0])]
    runs = [run('r2', idx, ['K2', 'S2'], stop_index=2, detour=detour)]
    if r1_ids:
        runs.append(run('r1', idx, r1_ids, stop_index=1))
    return decide(idx, robots, runs)['runs']['r2']


def test_parked_waits_while_others_still_need_the_way():
    d = parked(['K1', 'K2', 'T', 'P1'])
    assert d['kind'] == 'wait' and d['text'] == 'Giving way to r1 at S2'


def test_parked_resumes_after_others_pass():
    assert parked(['T', 'P1'])['kind'] == 'resume'


def test_driving_run_keeps_its_part():
    idx, robots, runs = three()
    runs[0].update(driving=True, part_to=3, stop_index=1)
    out = decide(idx, robots, runs)
    assert out['runs']['r1'] == {'kind': 'drive'}
    assert out['held']['p:K2'] == 'r1'
    assert out['runs']['r2']['kind'] == 'wait'


def test_higher_priority_yields_when_only_it_can_reach_staging():
    idx = bay()
    robots = [robot('r1', idx, 'K1'), robot('r2', idx, 'E')]
    runs = [run('r1', idx, ['K1', 'E', 'H1'], priority=60, stop_index=1),
            run('r2', idx, ['E', 'K1', 'K2', 'T', 'P2'], priority=50, stop_index=1)]
    out = decide(idx, robots, runs)
    assert out['runs']['r1']['kind'] == 'yield' and out['runs']['r1']['pin_id'] == 'S1'
    assert out['runs']['r2']['kind'] == 'wait'
    assert out['standoffs'] == []


def test_waiter_yields_when_idle_robot_is_boxed_in():
    idx = bay()
    robots = [robot('r1', idx, 'P1'), robot('r3', idx, 'T')]
    out = decide(idx, robots, [run('r3', idx, ['T', 'P1'], stop_index=1)])
    d = out['runs']['r3']
    assert d['kind'] == 'yield' and d['pin_id'] == 'S2' and d['yielded_to'] == ['r1']
    assert out['idle_moves'] == []


def test_parked_run_moves_the_idle_robot_on_its_way():
    idx = bay()
    detour = {'pin_id': 'S2', 'yielded_to': ['r1'], 'parked': True, 'target_id': 'P1'}
    robots = [robot('r1', idx, 'P1'), robot('r3', idx, 'S2')]
    out = decide(idx, robots, [run('r3', idx, ['T', 'K2', 'S2'], stop_index=3, detour=detour)])
    assert out['runs']['r3']['text'] == 'Giving way to r1 at S2'
    assert out['idle_moves'] == [{'robot_id': 'r1', 'pin_id': 'S1', 'for': 'r3'}]


def test_waiter_waits_when_only_a_moving_robot_boxes_in_the_idle_one():
    # Idle robot at I; its way to S runs through Y, booked by a driving run
    pins = [pin('W0', 0, 0), pin('X', 5, 0), pin('I', 10, 0), pin('Y', 15, 0), pin('Z', 20, 0),
            pin('Q', 15, -4), pin('S0', 0, 4, 'staging'), pin('S', 15, 4, 'staging')]
    links = ['W0|X', 'X|I', 'I|Y', 'Y|Z', 'Y|Q', 'W0|S0', 'Y|S']
    idx = GraphIndex({'pins': pins, 'links': links})
    robots = [robot('w', idx, 'X'), robot('i', idx, 'I'), robot('d', idx, 'Z')]
    runs = [run('w', idx, ['X', 'I', 'Y', 'Z'], stop_index=1),
            run('d', idx, ['Z', 'Y', 'Q'], stop_index=1, part_to=2, driving=True)]
    out = decide(idx, robots, runs)
    d = out['runs']['w']
    assert d['kind'] == 'wait' and d['holder'] == 'i'
    assert out['idle_moves'] == []


def test_waiter_does_not_give_way_when_that_frees_no_staging():
    # S2 is taken, so after r3 parks at S1 the idle r1 still has nowhere to go
    idx = bay()
    robots = [robot('r1', idx, 'P1'), robot('r3', idx, 'T'), robot('r2', idx, 'S2')]
    out = decide(idx, robots, [run('r3', idx, ['T', 'P1'], stop_index=1)])
    d = out['runs']['r3']
    assert d['kind'] == 'wait'
    assert d['text'] == 'Waiting for P1 (held by r1, idle, no free Staging)'
    assert out['idle_moves'] == []


@pytest.mark.parametrize('why', ['at station', 'charging', 'driving on its own', 'not ready'])
def test_holder_text_says_why(why):
    idx = bay()
    robots = [robot('r1', idx, 'E'), robot('r2', idx, 'K1', free=False, why=why)]
    out = decide(idx, robots, [run('r1', idx, ['E', 'K1', 'K2', 'T', 'P1'], stop_index=1)])
    assert out['runs']['r1']['text'] == f'Waiting for K1 (held by r2, {why})'
    assert out['idle_moves'] == []
