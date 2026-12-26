"""A patrol under random dropouts, lost messages and C2 restarts: nothing is lost, nothing is done
twice, and the robot never drives while its mission is paused."""

import random

import pytest

from c2_fleet import missions

from test_missions import (  # noqa: F401  plan_inline is used by every test here
    MSim, b, goto, photos, plan_inline, sound, va, wait)
from test_traffic_sim import NEAR_M, run_async

SEEDS = range(12)


@pytest.fixture(autouse=True)
def remember(monkeypatch):
    """Without Mongo an ended mission is only kept in memory."""
    monkeypatch.setattr(missions, 'RECENT_SEC', 1e9)


class Weather:
    """Cuts robots off for a while, loses single messages, and restarts C2 now and then."""

    def __init__(self, sim, seed, restarts=True):
        self.sim, self.rng, self.restarts = sim, random.Random(seed), restarts
        self.until = {}
        self.loss = 0.05
        self.n = 0
        sim.gw.chance = lambda: self.rng.random() < self.loss

    def step(self):
        """Once per simulated step."""
        for rid in self.sim.robots:
            if self.sim.t >= self.until.get(rid, 0.0):
                self.sim.gw.offline.discard(rid)
                if self.rng.random() < 0.01:
                    self.sim.gw.offline.add(rid)
                    self.until[rid] = self.sim.t + self.rng.choice((3, 20, 90))
                    self.n += 1
        return self.restarts and self.rng.random() < 0.002


def patrol():
    return (va(), sound('announcement'),
            b('repeat', [goto('P1'), photos(), wait(4), goto('P2'), photos(),
                         b('notify', text='Lap done')], times=2),
            goto('H1'), va(on=False), sound(on=False))


async def ride(sim, sky, done, limit=3000):
    """Run until done(); the C2 side is replaced by a fresh one whenever the weather says so."""
    driven = []

    def step():
        restart = sky.step()
        for rid, ex in sim.execs.items():
            m = ex.view()
            if m and m['state'] == 'paused' and sim.nav(rid) == 'navigating':
                driven.append(sim.t)
        return restart or done()
    while not done() and sim.t < limit:
        await sim.until(step, limit=limit - sim.t)
        if not done():
            old = sim.eng
            sim.eng = sim.engine()
            sim.eng._loop = old._loop
            sim.eng._live, sim.eng._owed = old._live, old._owed
            sim.eng._recent = old._recent
            sim.eng._rt = {k: type(v)() for k, v in old._rt.items()}
            old._rt = {}
    return driven


@pytest.mark.parametrize('seed', SEEDS)
def test_patrol_survives(seed):
    sim = MSim({'r1': 'H1'})
    sky = Weather(sim, seed)

    async def go():
        await sim.up()
        mid = sim.new(*patrol())
        driven = await ride(sim, sky, lambda: sim.state(mid) == 'completed')
        m = sim.m(mid)
        assert m['state'] == 'completed', (sky.n, sim.t, m['state'], m['message'], sim.said(mid))
        sky.loss, sky.restarts, sim.gw.offline = 0, False, set()
        assert await sim.until(lambda: not sim.execs['r1']._all, limit=200)
        m = sim.m(mid)
        assert [s['key'] for s in m['shots']] == [f'shot_{i}' for i in range(1, 5)]
        assert [s['place'] for s in m['shots']] == ['P1', 'P2', 'P1', 'P2']
        assert sorted(set(sim.uploads)) == sorted((mid, s['key']) for s in m['shots'])
        # "Already at": C2 was restarted just as the robot got there
        texts = [e['text'].replace('Already at', 'Arrived at') for e in m['events']]
        robot = [x for x in texts if x.startswith(('Arrived', '1 photo', 'Lap'))]
        lap = ['Arrived at P1', '1 photo taken at P1', 'Arrived at P2', '1 photo taken at P2',
               'Lap done']
        assert robot == ['Lap 1 of 2', *lap, 'Lap 2 of 2', *lap, 'Arrived at H1']
        assert len(sim.sent('photos')) == 4
        assert driven == [] and sky.n
    run_async(go())


def test_it_would_notice():
    """The same patrol when the robot forgets what it did instead of repeating it."""
    lost = 0
    for seed in SEEDS:
        sim = MSim({'r1': 'H1'})
        sky = Weather(sim, seed)

        async def go(sim=sim, sky=sky):
            await sim.up()
            ex = sim.execs['r1']
            tick = ex.tick

            def forgetful():
                tick()
                if ex._m:
                    ex.ack(ex._m['mission_id'], ex._m['seq'])
            ex.tick = forgetful
            mid = sim.new(*patrol())
            await ride(sim, sky, lambda: sim.state(mid) == 'completed', limit=800)
            m = sim.m(mid)
            return m['state'] != 'completed' or \
                sum('1 photo' in e['text'] for e in m['events']) != 4
        out = []

        async def keep(go=go):
            out.append(await go())
        run_async(keep())
        lost += out[0]
    assert lost > len(SEEDS) / 2


@pytest.mark.parametrize('seed', range(6))
def test_two_robots_on_one_corridor(seed):
    sim = MSim({'r1': 'H1', 'r2': 'H2'})
    sky = Weather(sim, seed, restarts=False)

    async def go():
        await sim.up()
        a = sim.new(goto('P1'), photos(), goto('H1'), robot='r1')
        c = sim.new(goto('P2'), photos(), goto('H2'), robot='r2')
        driven = await ride(sim, sky, lambda: {sim.state(a), sim.state(c)} == {'completed'})
        assert {sim.state(a), sim.state(c)} == {'completed'}, (sim.said(a), sim.said(c))
        assert driven == []
    run_async(go())
    assert sim.closest > NEAR_M
