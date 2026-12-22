"""Charge: send a robot to the nearest charger nobody uses, on the simulated bay."""

import pytest

from c2_fleet.runs import NO_CHARGERS, NO_FREE_CHARGER, RunRefused

from test_traffic_sim import LINKS, PINS, Graphs, Sim, pin, run_async

pytest.importorskip('c2_mock.robot')

# C1 just off the bay's exit, C2 at the far end past the POIs
TWO = (PINS + [pin('C1', 4, 7, 'charger'), pin('C2', 25, 4, 'charger')],
       LINKS + ['E|C1', 'P3|C2'])
ONE = (PINS + [pin('C1', 4, 7, 'charger')], LINKS + ['E|C1'])


def nav(sim, rid):
    return sim.robots[rid].status(sim.t)['navigation_state']


async def charge(sim, rid):
    if sim.ex._loop is None:
        await sim.ex.load()
    sim.feed()
    run = await sim.ex.charge(rid)
    sim.tracked.append(run['run_id'])
    return run


def test_charge_picks_nearest_and_ends_charging():
    sim = Sim({'r1': 'H1'}, graphs=Graphs(*TWO))

    async def scenario():
        run = await charge(sim, 'r1')
        assert run['target']['pin_id'] == 'C1' and run['mode'] == 'through'
        assert [s['id'] for s in run['stops']] == ['H1', 'E', 'C1']
        assert await sim.run_until(lambda: sim.ended(run))
        assert sim.ended(run) == 'completed'
    run_async(scenario())
    assert nav(sim, 'r1') == 'charging'


def test_charge_skips_occupied_charger():
    sim = Sim({'r1': 'H1', 'r2': 'E'}, graphs=Graphs(*TWO))

    async def scenario():
        first = await sim.go('r2', 'C1')
        assert await sim.run_until(lambda: nav(sim, 'r2') == 'charging')
        assert sim.ended(first) == 'completed'
        run = await charge(sim, 'r1')
        assert run['target']['pin_id'] == 'C2'
    run_async(scenario())


def test_charge_skips_charger_another_robot_is_heading_to():
    sim = Sim({'r1': 'H1', 'r2': 'K1'}, graphs=Graphs(*TWO))

    async def scenario():
        await sim.go('r2', 'C1')
        run = await charge(sim, 'r1')
        assert run['target']['pin_id'] == 'C2'
    run_async(scenario())


def test_charge_refused_when_no_free_charger():
    sim = Sim({'r1': 'H1', 'r2': 'E'}, graphs=Graphs(*ONE))

    async def scenario():
        await sim.go('r2', 'C1')
        assert await sim.run_until(lambda: nav(sim, 'r2') == 'charging')
        with pytest.raises(RunRefused, match=NO_FREE_CHARGER):
            await charge(sim, 'r1')
    run_async(scenario())


def test_charge_refused_without_chargers():
    sim = Sim({'r1': 'H1'})

    async def scenario():
        with pytest.raises(RunRefused, match=NO_CHARGERS):
            await charge(sim, 'r1')
    run_async(scenario())


def test_charge_refused_when_already_at_a_charger():
    sim = Sim({'r1': 'E'}, graphs=Graphs(*ONE))

    async def scenario():
        await sim.go('r1', 'C1')
        assert await sim.run_until(lambda: nav(sim, 'r1') == 'charging')
        with pytest.raises(RunRefused, match='already at C1'):
            await charge(sim, 'r1')
    run_async(scenario())
