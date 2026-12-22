"""Replace: a new route for a robot that has one cancels the old route first."""

import asyncio

import pytest

from c2_fleet.runs import ALREADY_RUNNING, ROUTE_CHANGED, RunRefused

from test_traffic_sim import Sim, run_async

pytest.importorskip('c2_mock.robot')


def nav(sim, rid):
    return sim.robots[rid].status(sim.t)['navigation_state']


async def replace(sim, rid, target, mode='through', stops=None):
    sim.feed()
    pv = await asyncio.to_thread(sim.ex.plan, rid, target)
    expect = stops if stops is not None else [s['id'] for s in pv[mode]['stops']]
    run = await sim.ex.start(rid, target, mode, False, expect, replace=True)
    sim.tracked.append(run['run_id'])
    return run


def test_replace_cancels_old_route_and_drives_the_new_one():
    sim = Sim({'r1': 'H1'})

    async def scenario():
        old = await sim.go('r1', 'P3')
        assert await sim.run_until(lambda: nav(sim, 'r1') == 'navigating')
        new = await replace(sim, 'r1', 'S1')
        assert sim.ex.get_run(old['run_id'])['state'] == 'cancelled'
        assert 'Replaced' in sim.ex.get_run(old['run_id'])['message']
        assert new['target']['pin_id'] == 'S1'
        assert await sim.run_until(lambda: sim.ended(new))
        assert sim.ended(new) == 'completed'
    run_async(scenario())
    assert 'P3' not in sim.seen['r1']


def test_new_route_without_replace_is_still_refused():
    sim = Sim({'r1': 'H1'})

    async def scenario():
        await sim.go('r1', 'P3')
        assert await sim.run_until(lambda: nav(sim, 'r1') == 'navigating')
        with pytest.raises(RunRefused, match=ALREADY_RUNNING):
            await sim.go('r1', 'S1')
    run_async(scenario())


def test_refused_replacement_keeps_the_old_route():
    sim = Sim({'r1': 'H1'})

    async def scenario():
        old = await sim.go('r1', 'P3')
        assert await sim.run_until(lambda: nav(sim, 'r1') == 'navigating')
        with pytest.raises(RunRefused, match=ROUTE_CHANGED):
            await replace(sim, 'r1', 'S1', stops=['nope'])
        assert sim.ex.get_run(old['run_id'])['state'] == 'executing'
        assert nav(sim, 'r1') == 'navigating'
    run_async(scenario())
