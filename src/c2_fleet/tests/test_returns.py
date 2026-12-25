"""After a completed or cancelled mission C2 sends the robot to a charger, until the operator or a mission wants it."""

import os
import random

import pytest

from test_missions import MSim, goto, photos, wait  # also skips without the mock
from test_missions import plan_inline  # noqa: F401
from test_traffic_sim import LINKS, PINS, Graphs, pin, run_async

ONE = (PINS + [pin('C1', 4, 7, 'charger')], LINKS + ['E|C1'])


class RSim(MSim):
    def __init__(self, starts, graph=ONE):
        super().__init__(starts)
        self.ex.graphs = Graphs(*graph)

    def nav(self, rid):
        return self.robots[rid].status(self.t)['navigation_state']

    def run(self, rid):
        return self.ex.view_for(rid, self.t)

    def returning(self, rid):
        r = self.run(rid)
        return bool(r) and r['origin'] == 'return' and r['ended_at'] is None

    def moving_back(self, rid):
        return lambda: self.returning(rid) and self.nav(rid) == 'navigating'

    def still(self, rid):
        """Nothing sends it anywhere for a while."""
        async def go():
            await self.until(lambda: False, limit=40)
            return not self.returning(rid) and self.nav(rid) not in ('navigating', 'charging')
        return go()


def scenario(starts, go, **kw):
    async def main():
        sim = RSim(starts, **kw)
        await sim.up()
        await go(sim)
    run_async(main())


def test_returns_and_charges_after_a_completed_mission():
    async def go(sim):
        mid = sim.new(goto('P1'))
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        assert await sim.until(lambda: sim.returning('r1'), limit=10)
        assert sim.run('r1')['priority'] == 0 and sim.run('r1')['target']['pin_id'] == 'C1'
        assert await sim.until(lambda: sim.nav('r1') == 'charging')
        assert sim.eng.returns.view('r1') is None
    scenario({'r1': 'H1'}, go)


def test_cancelled_return_stays_where_it_is():
    async def go(sim):
        sim.new(goto('P1'))
        assert await sim.until(sim.moving_back('r1'))
        await sim.ask(sim.ex.cancel('r1'))
        assert await sim.still('r1')
    scenario({'r1': 'H1'}, go)


def test_a_new_goal_replaces_the_return_for_good():
    async def go(sim):
        sim.new(goto('P1'))
        assert await sim.until(sim.moving_back('r1'))
        # As a page that has not heard of the return yet sends it: no replace
        run = await sim.ask(sim.ex.start('r1', 'S2', 'through', False, None))
        assert await sim.until(lambda: sim.ex.get_run(run['run_id'])['state'] == 'completed')
        assert await sim.still('r1')
    scenario({'r1': 'H1'}, go)


def test_a_mission_takes_a_returning_robot_and_stops_it_first():
    async def go(sim):
        sim.new(goto('P1'))
        assert await sim.until(sim.moving_back('r1'))
        mid = sim.new(photos(), wait(5), goto('P2'))
        assert await sim.until(lambda: sim.state(mid) == 'running', limit=15)
        assert sim.nav('r1') not in ('navigating', 'map_switching') and not sim.returning('r1')
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        assert sim.near('r1', 'P2')
        assert await sim.until(lambda: sim.nav('r1') == 'charging')
    scenario({'r1': 'H1'}, go)


def test_a_low_battery_keeps_returning():
    async def go(sim):
        sim.new(goto('P1'))
        assert await sim.until(sim.moving_back('r1'))
        sim.robots['r1'].battery_set(20)
        mid = sim.new(goto('P2'))
        assert await sim.until(lambda: sim.nav('r1') == 'charging')
        assert sim.state(mid) == 'queued' and 'battery' in sim.m(mid)['queue_why']
    scenario({'r1': 'H1'}, go)


def test_a_waiting_mission_goes_first():
    async def go(sim):
        a, b = sim.new(goto('P1')), sim.new(goto('P2'))
        assert await sim.until(lambda: sim.state(a) == 'completed')
        assert await sim.until(lambda: sim.state(b) == 'running', limit=10)
        assert not [r for r in sim.ex.list_runs('r1') if r['origin'] == 'return']
    scenario({'r1': 'H1'}, go)


def test_returns_after_a_cancelled_mission():
    async def go(sim):
        mid = sim.new(goto('P1'))
        assert await sim.until(lambda: sim.nav('r1') == 'navigating')
        await sim.cancel(mid)
        assert await sim.until(lambda: sim.returning('r1'), limit=20)
        assert await sim.until(lambda: sim.nav('r1') == 'charging')
        assert sim.state(mid) == 'cancelled'
    scenario({'r1': 'H1'}, go)


def test_a_cancelled_mission_that_never_started_sends_nobody():
    async def go(sim):
        a, b = sim.new(goto('P1'), wait(30)), sim.new(goto('P2'))
        assert await sim.until(lambda: sim.state(a) == 'running')
        await sim.cancel(b)
        assert not sim.eng.returns._due and sim.state(a) == 'running'
    scenario({'r1': 'H1'}, go)


def test_an_offline_robot_returns_once_it_has_heard_the_cancel():
    async def go(sim):
        mid = sim.new(wait(200), goto('P1'))
        assert await sim.until(lambda: sim.m(mid)['sent'])
        sim.gw.offline.add('r1')
        await sim.until(lambda: False, limit=20)
        await sim.cancel(mid)
        await sim.until(lambda: False, limit=20)
        assert sim.eng.returns.view('r1') is not None and not sim.returning('r1')
        sim.gw.lose(*['mission:cancel'] * 40)      # back, but it misses the cancel for a while
        sim.gw.offline.discard('r1')
        early = []

        def back():
            if sim.returning('r1') and sim.eng._owed:
                early.append(sim.t)
            return sim.nav('r1') == 'charging'
        assert await sim.until(back)
        assert not early
    scenario({'r1': 'H1'}, go)


def test_no_return_after_a_failed_mission():
    async def go(sim):
        mid = sim.new(goto('P1', on_fail='fail'))
        assert await sim.until(lambda: sim.nav('r1') == 'navigating')
        sim.robots['r1'].fail_goal()
        assert await sim.until(lambda: sim.state(mid) == 'failed')
        assert await sim.still('r1')
    scenario({'r1': 'H1'}, go)


def test_waits_for_a_free_charger():
    async def go(sim):
        await sim.ask(sim.ex.charge('r2'))
        assert await sim.until(lambda: sim.nav('r2') == 'charging')
        sim.new(goto('P1'), robot='r1')
        assert await sim.until(lambda: 'charger' in ((sim.eng.returns.view('r1') or {}).get('why') or ''))
        await sim.ask(sim.ex.start('r2', 'S1', 'through', False, None))
        assert await sim.until(lambda: sim.nav('r1') == 'charging')
    scenario({'r1': 'H1', 'r2': 'E'}, go)


def test_a_paused_robot_returns_once_unpaused():
    async def go(sim):
        mid = sim.new(goto('P1'), wait(5))
        assert await sim.until(lambda: sim.near('r1', 'P1') and sim.nav('r1') != 'navigating')
        sim.robots['r1'].pause(True)
        assert await sim.until(lambda: sim.state(mid) == 'completed', limit=30)
        assert await sim.still('r1')
        sim.robots['r1'].pause(False)
        assert await sim.until(lambda: sim.nav('r1') == 'charging')
    scenario({'r1': 'H1'}, go)


def test_a_failing_return_gives_up():
    async def go(sim):
        sim.new(goto('P1'))
        for _ in range(3):
            assert await sim.until(sim.moving_back('r1'), limit=60)
            sim.robots['r1'].fail_goal()
            assert await sim.until(lambda: not sim.returning('r1'), limit=10)
        assert await sim.still('r1')
        assert sim.eng.returns.view('r1') is None
    scenario({'r1': 'H1'}, go)


def test_off_means_off():
    async def go(sim):
        sim.eng.returns.set_enabled(False)
        mid = sim.new(goto('P1'))
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        assert await sim.still('r1')
    scenario({'r1': 'H1'}, go)


@pytest.mark.parametrize('graph', [(PINS, LINKS)])
def test_a_graph_without_chargers_is_left_alone(graph):
    async def go(sim):
        mid = sim.new(goto('P1'))
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        assert await sim.still('r1')
        assert sim.eng.returns.view('r1') is None
    scenario({'r1': 'H1'}, go, graph=graph)


THREE = (PINS + [pin('C1', 4, 7, 'charger'), pin('C2', 6, 7, 'charger'), pin('C3', 7, 1, 'charger')],
         LINKS + ['E|C1', 'E|C2', 'E|C3'])


@pytest.mark.parametrize('seed', range(int(os.environ.get('SWEEP_FROM', 0)),
                                       int(os.environ.get('SWEEP_TO', 3))))
def test_busy_fleet_ends_on_its_chargers(seed):
    rnd = random.Random(seed)

    async def go(sim):
        now = {}     # mission -> (state, message, why it waits): ended ones are forgotten after a while

        def look():
            for mid in now:
                m = sim.m(mid)
                if m:
                    now[mid] = (m['state'], m['message'], m['queue_why'])
            return all(x[0] in ('completed', 'paused', 'failed') for x in now.values())
        for _ in range(10):
            now[sim.new(goto(rnd.choice(['P1', 'P2', 'P3'])), photos())] = ('queued', '', '')
            await sim.until(lambda: look() and False, limit=rnd.uniform(5, 60))
        await sim.until(look, limit=1200)
        used = {r for r, kind, _a in sim.gw.calls if kind == 'mission:start'}
        assert {x[0] for x in now.values()} == {'completed'}, now
        assert await sim.until(lambda: all(sim.nav(r) == 'charging' for r in used), limit=600), \
            [(r, sim.nav(r), sim.eng.returns.view(r), (sim.run(r) or {}).get('message'))
             for r in used]
    scenario({'r1': 'H1', 'r2': 'H2', 'r3': 'H3'}, go, graph=THREE)
