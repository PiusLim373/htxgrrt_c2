"""end_action on every navplan, hold and clear plans, and robots traffic must leave alone:
c2_fleet's executor driving c2_mock robots in simulated time."""

import asyncio
import math

import pytest

from c2_fleet import traffic
from c2_fleet.runs import AT_STATION, RunRefused

from test_traffic_sim import LINKS, MAP, PINS, XY, Graphs, Sim, pin, run_async

mock = pytest.importorskip('c2_mock.robot')


def park(sim, rid, end_action='station', kind='poi'):
    """Put a robot in an end state where it stands, as a plan sent from its own UI would."""
    x, y = sim.pose(rid)
    wp = {'id': 1, 'name': 'here', 'map_id': MAP, 'type': kind,
          'pose': {'position': {'x': x, 'y': y, 'z': 0.0},
                   'orientation': {'x': 0.0, 'y': 0.0, 'z': 0.0, 'w': 1.0}}}
    ok, msg = sim.robots[rid].navplan(99, [wp], end_action)
    assert ok, msg
    sim.robots[rid].tick(0.2)
    sim.feed()


def nav(sim, rid):
    return sim.robots[rid].status(sim.t)['navigation_state']


def ends(sim, rid):
    return [a['end_action'] for a in sim.gw.navplans(rid)]


def near(sim, rid, pid, tol=0.3):
    x, y = sim.pose(rid)
    return math.hypot(x - XY[pid][0], y - XY[pid][1]) < tol


def wait_text(sim, run):
    return (sim.ex.get_run(run['run_id'])['wait'] or {}).get('text', '')


def blocked(sim):
    """r2 at H2 is sent to P1, but r3 sits at the only exit E."""
    async def setup():
        run = await sim.go('r2', 'P1')
        assert await sim.run_until(lambda: nav(sim, 'r2') == 'waiting', limit=sim.t + 10)
        return run
    return setup()


# -- end_action per part ----------------------------------------------------------------

def test_end_action_for():
    to = {'stops': [{'type': 'simple'}, {'type': 'action'}], 'detour': None}
    assert traffic.end_action_for(to, False) == 'wait'
    assert traffic.end_action_for(to, True) == 'station'
    assert traffic.end_action_for({**to, 'stops': [{'type': 'home'}]}, True) == 'station'
    assert traffic.end_action_for({**to, 'stops': [{'type': 'charger'}]}, True) == 'charge'
    assert traffic.end_action_for({**to, 'stops': [{'type': 'staging'}]}, True) == 'idle'
    park_part = {'stops': [{'type': 'staging'}], 'detour': {'parked': False}}
    assert traffic.end_action_for(park_part, True) == 'wait'


def test_split_route_waits_then_ends_station():
    sim = Sim({'r1': 'H1', 'r2': 'H2'})

    async def scenario():
        a = await sim.go('r1', 'P1')
        b = await sim.go('r2', 'P2')
        assert await sim.run_until(lambda: sim.ended(a) and sim.ended(b))
    run_async(scenario())
    for rid in ('r1', 'r2'):
        e = ends(sim, rid)
        assert e[-1] == 'station' and set(e[:-1]) <= {'wait'}
        assert nav(sim, rid) == 'station'
    assert len(ends(sim, 'r1')) + len(ends(sim, 'r2')) > 2


def test_charger_ends_charge_and_staging_ends_idle():
    pins = PINS + [pin('C1', 4, 7, 'charger')]
    sim = Sim({'r1': 'E', 'r2': 'K2'}, graphs=Graphs(pins, LINKS + ['E|C1']))

    async def scenario():
        a = await sim.go('r1', 'C1')
        b = await sim.go('r2', 'S2')
        assert await sim.run_until(lambda: sim.ended(a) and sim.ended(b))
    run_async(scenario())
    assert ends(sim, 'r1')[-1] == 'charge' and nav(sim, 'r1') == 'charging'
    assert sim.gw.navplans('r1')[-1]['waypoints'][-1]['type'] == 'charger'
    assert ends(sim, 'r2') == ['idle'] and nav(sim, 'r2') == 'idle'
    assert sim.gw.navplans('r2')[-1]['waypoints'][-1]['type'] == 'staging'


def test_give_way_parks_waiting_then_ends_station():
    sim = Sim({'r1': 'T', 'r2': 'E'})

    async def scenario():
        a = await sim.go('r1', 'H1', priority=60)
        b = await sim.go('r2', 'P2')
        assert await sim.run_until(lambda: sim.ended(a) and sim.ended(b))
    run_async(scenario())
    yielder = next(r for r in ('r1', 'r2') if sim.seen[r] & {'S1', 'S2'})
    plans = sim.gw.navplans(yielder)
    parks = [p for p in plans if p['waypoints'][-1]['type'] == 'staging']
    assert parks and all(p['end_action'] == 'wait' for p in parks)
    assert plans[-1]['end_action'] == 'station'


def test_idle_move_ends_idle():
    sim = Sim({'r1': 'H1', 'r2': 'K1'})

    async def scenario():
        a = await sim.go('r1', 'P1')
        assert await sim.run_until(lambda: sim.ended(a))
    run_async(scenario())
    moves = sim.gw.navplans('r2')
    assert moves and moves[-1]['waypoints'][-1]['type'] == 'staging'
    assert moves[-1]['end_action'] == 'idle' and nav(sim, 'r2') == 'idle'


# -- hold plans ---------------------------------------------------------------------------

def test_blocked_idle_robot_gets_hold():
    sim = Sim({'r2': 'H2', 'r3': 'E'})
    park(sim, 'r3')

    async def scenario():
        b = await blocked(sim)
        view = sim.ex.get_run(b['run_id'])
        assert view['state'] == 'waiting' and view['stop_index'] == 0
        assert 'held by r3, at station' in wait_text(sim, b)
        hold = sim.gw.navplans('r2')[-1]
        assert hold['end_action'] == 'wait' and len(hold['waypoints']) == 1
        assert near(sim, 'r2', 'H2')
    run_async(scenario())


def test_hold_completed_does_not_advance():
    sim = Sim({'r2': 'H2', 'r3': 'E'})
    park(sim, 'r3')

    async def scenario():
        b = await blocked(sim)
        assert not await sim.run_until(lambda: sim.ended(b), limit=sim.t + 5)
        assert sim.ex.get_run(b['run_id'])['stop_index'] == 0
        assert sim.robots['r3'].station_release()[0]
        assert await sim.run_until(lambda: sim.ended(b))
        assert sim.ended(b) == 'completed'
    run_async(scenario())
    assert near(sim, 'r2', 'P1') and nav(sim, 'r2') == 'station'


def test_release_lets_waiter_go():
    sim = Sim({'r2': 'H2', 'r3': 'E'})
    park(sim, 'r3')

    async def scenario():
        b = await blocked(sim)
        assert sim.gw.navplans('r3') == []
        assert sim.robots['r3'].station_release()[0]
        assert await sim.run_until(lambda: sim.ended(b))
    run_async(scenario())
    moves = sim.gw.navplans('r3')
    assert moves[-1]['end_action'] == 'idle'
    assert moves[-1]['waypoints'][-1]['type'] == 'staging'


def test_one_hold_in_flight():
    sim = Sim({'r2': 'H2', 'r3': 'E'})
    park(sim, 'r3')

    async def scenario():
        sim.gw.gate = asyncio.Event()
        b = await sim.go('r2', 'P1')
        await sim.run_until(lambda: False, limit=sim.t + 15)
        assert len(sim.gw.navplans('r2')) == 1
        sim.gw.gate.set()
        assert await sim.run_until(lambda: nav(sim, 'r2') == 'waiting', limit=sim.t + 5)
        assert sim.ex.get_run(b['run_id'])['state'] == 'waiting'
    run_async(scenario())


# -- clearing a C2 WAITING ------------------------------------------------------------------

def test_cancel_clears_waiting():
    sim = Sim({'r2': 'H2', 'r3': 'E'})
    park(sim, 'r3')

    async def scenario():
        b = await blocked(sim)
        res = await sim.ex.cancel('r2')
        assert res['success']
        assert sim.ex.get_run(b['run_id'])['state'] == 'cancelled'
        assert await sim.run_until(lambda: nav(sim, 'r2') == 'idle', limit=sim.t + 10)
    run_async(scenario())
    assert ends(sim, 'r2')[-1] == 'idle'
    assert near(sim, 'r2', 'H2')


def test_clear_waits_for_unpause():
    sim = Sim({'r2': 'H2', 'r3': 'E'})
    park(sim, 'r3')

    async def scenario():
        await blocked(sim)
        sim.robots['r2'].pause(True)
        await sim.ex.cancel('r2')
        sent = len(sim.gw.navplans('r2'))
        await sim.run_until(lambda: False, limit=sim.t + 10)
        assert len(sim.gw.navplans('r2')) == sent and nav(sim, 'r2') == 'paused'
        sim.robots['r2'].pause(False)
        assert await sim.run_until(lambda: nav(sim, 'r2') == 'idle', limit=sim.t + 10)
    run_async(scenario())


# -- robots traffic leaves alone ------------------------------------------------------------

def test_station_robot_holds_its_spot():
    sim = Sim({'r2': 'H2', 'r3': 'E'})
    park(sim, 'r3')
    sim.robots['r3'].pause(True)

    async def scenario():
        b = await sim.go('r2', 'P1')
        await sim.run_until(lambda: False, limit=sim.t + 10)
        assert 'held by r3, paused' in wait_text(sim, b)
        sim.robots['r3'].pause(False)
        await sim.run_until(lambda: False, limit=sim.t + 10)
        assert 'held by r3, at station' in wait_text(sim, b)
        assert sim.gw.navplans('r3') == [] and near(sim, 'r3', 'E')
    run_async(scenario())


@pytest.mark.parametrize('why', ['charging', 'driving on its own'])
def test_charging_and_self_driven_not_moved(why):
    sim = Sim({'r2': 'H2', 'r3': 'E'})
    if why == 'charging':
        park(sim, 'r3', 'charge', 'charger')
    else:
        sim.robots['r3'].set_flag('stuck', True)
        park(sim, 'r3', 'idle')
        x, y = XY['K1']
        wp = {'id': 1, 'name': 'far', 'map_id': MAP, 'type': 'simple',
              'pose': {'position': {'x': x, 'y': y, 'z': 0.0},
                       'orientation': {'x': 0.0, 'y': 0.0, 'z': 0.0, 'w': 1.0}}}
        assert sim.robots['r3'].navplan(100, [wp], 'idle')[0]
        sim.robots['r3'].tick(0.2)
        sim.feed()

    async def scenario():
        b = await sim.go('r2', 'P1')
        await sim.run_until(lambda: False, limit=sim.t + 10)
        assert f'held by r3, {why}' in wait_text(sim, b)
        assert sim.gw.navplans('r3') == [] and near(sim, 'r3', 'E')
    run_async(scenario())


def test_start_refused_at_station():
    sim = Sim({'r1': 'H1'})
    park(sim, 'r1')

    async def scenario():
        with pytest.raises(RunRefused, match=AT_STATION):
            await sim.go('r1', 'P1')
    run_async(scenario())
