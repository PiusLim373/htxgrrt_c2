"""Missions while the robot can't be reached, messages get lost, or either side restarts."""

import asyncio

import pytest

from c2_fleet import runs
from c2_fleet.missions import MissionRefused

from test_missions import (  # noqa: F401  plan_inline is used by every test here
    b, driving, goto, photos, plan_inline, scenario, sound, va, wait)


def test_local_skills_go_on_offline_and_c2_catches_up():
    async def go(sim):
        mid = sim.new(goto('P1'), photos(), wait(5), photos(), goto('H1'))
        assert await sim.until(lambda: sim.m(mid)['until'] is not None)
        sim.gw.offline = {'r1'}
        await sim.until(lambda: False, limit=60)
        m = sim.m(mid)
        assert m['offline_since'] is not None and len(m['shots']) == 1
        assert sim.execs['r1'].view()['done'] == 4     # everything up to the next route
        sim.gw.offline = set()
        assert await sim.until(lambda: sim.state(mid) == 'completed'), sim.said(mid)
        m = sim.m(mid)
        assert len(m['shots']) == 2 and m['offline_since'] is None
        assert m['uploaded'] == ['shot_1', 'shot_2']
        assert [e['at'] for e in m['events']] == sorted(e['at'] for e in m['events'])
        taken = [e['at'] for e in m['events'] if 'taken' in e['text']]
        assert taken == [s['at'] for s in m['shots']]
    scenario({'r1': 'H1'}, go)


def test_offline_on_the_way_finishes_the_part_and_is_told_once():
    async def go(sim):
        mid = sim.new(goto('P2'), wait(1))
        assert await sim.until(driving(sim))
        sim.gw.offline = {'r1'}
        assert not await sim.until(lambda: sim.state(mid) != 'running', limit=200)
        assert 'offline for 30 s on the way to P2' in sim.m(mid)['notice']['text']
        assert sim.said(mid).count('offline') == 1
        sim.gw.offline = set()
        assert await sim.until(lambda: sim.state(mid) == 'completed'), sim.said(mid)
        assert sim.near('r1', 'P2')
    scenario({'r1': 'H1'}, go)


# -- handing a mission over ------------------------------------------------------------------

def test_lost_start_reply_does_not_give_the_mission_to_a_second_robot():
    async def go(sim):
        sim.gw.lose('mission:start reply')
        mid = sim.new(goto('P1'))
        assert await sim.until(lambda: sim.execs['r2'].view(), limit=5)
        sim.gw.offline = {'r2'}
        await sim.until(lambda: False, limit=60)
        assert sim.execs['r1'].view() is None and sim.m(mid)['robot_id'] == 'r2'
        sim.gw.offline = set()
        assert await sim.until(lambda: sim.state(mid) == 'completed')
    scenario({'r1': 'H1', 'r2': 'T'}, go)


def test_refused_start_goes_back_to_the_queue():
    async def go(sim):
        sim.execs['r2'].command('start', {'mission_id': 'm_x', 'label': 'Other',
                                          'blocks': [wait(100)]})
        sim.eng._stranger = lambda *_a: None       # leave the stray mission alone here
        mid = sim.new(goto('P1'), robot='r2')
        assert await sim.until(lambda: 'did not take it' in sim.said(mid), limit=5)
        assert sim.state(mid) == 'queued' and 'Other' in sim.m(mid)['queue_why']
        sim.execs['r2'].command('cancel', {'mission_id': 'm_x'})
        assert await sim.until(lambda: sim.state(mid) == 'completed')
    scenario({'r1': 'H1', 'r2': 'T'}, go)


def test_a_robot_without_the_executor_gets_no_missions():
    async def go(sim):
        sim.registry.handshake('r1', {'type': 'quadruped'}, '10.0.0.10', 3001, 9090, 1.0,
                               skills=('va',))
        sim.feed()
        ranked = await sim.eng.candidates(sim.flow(wait(1)))
        assert ranked[0]['why'] == 'it has no mission executor yet'
        assert [c['able'] for c in ranked] == [False]
    scenario({'r1': 'H1'}, go)


# -- pausing and cancelling a robot that can't hear ------------------------------------------------

def test_cancel_while_offline_ends_it_here_and_on_the_robot_when_back():
    async def go(sim):
        mid = sim.new(va(), goto('P2'), wait(1))
        assert await sim.until(driving(sim))
        sim.gw.offline = {'r1'}
        sim.feed()
        await sim.cancel(mid)
        m = sim.m(mid)
        assert m['state'] == 'cancelled' and m['owed'] and 'carries on' in sim.said(mid)
        assert sim.execs['r1'].view()['state'] == 'running'
        sim.gw.offline = set()
        nxt = sim.new(wait(1))
        assert await sim.until(lambda: not sim.m(mid)['owed'], limit=5)
        assert sim.nav('r1') != 'navigating'
        assert await sim.until(lambda: sim.sent('va')[-1] == {'on': False}, limit=2)
        assert await sim.until(lambda: sim.state(nxt) == 'completed')
        assert sim.state(mid) == 'cancelled'
    scenario({'r1': 'H1'}, go)


def test_after_a_cancel_the_record_shows_when_the_robot_stopped():
    async def go(sim):
        mid = sim.new(va(), wait(100))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=5)
        assert sim.m(mid)['va']
        await sim.cancel(mid)
        assert await sim.until(lambda: sim.m(mid)['va'] is None, limit=5)
        said = [e['text'] for e in sim.m(mid)['events']]
        assert said.count('Cancelled by the operator') == 1
        assert said.count('Stopped on r1') == 1
    scenario({'r1': 'H1'}, go)


def test_no_new_mission_until_the_cancel_is_confirmed():
    async def go(sim):
        mid = sim.new(wait(100))
        assert await sim.until(lambda: sim.execs['r1'].view(), limit=5)
        sim.gw.lose(*['mission:cancel'] * 6)
        await sim.cancel(mid)
        nxt = sim.new(wait(1))
        assert await sim.until(lambda: 'still ending' in sim.m(nxt)['queue_why'], limit=5)
        assert await sim.until(lambda: sim.state(nxt) == 'completed')
    scenario({'r1': 'H1'}, go)


def test_pause_wish_is_sent_when_the_robot_is_back():
    async def go(sim):
        mid = sim.new(wait(200))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=5)
        sim.gw.offline = {'r1'}
        sim.feed()
        await sim.pause(mid)
        await sim.pause(mid)
        assert sim.m(mid)['wish'] == 'pause' and sim.state(mid) == 'running'
        sim.gw.offline = set()
        assert await sim.until(lambda: sim.state(mid) == 'paused', limit=5)
        assert sim.m(mid)['wish'] is None and sim.paused('r1')
        assert sim.said(mid).count('Pausing as soon') == 1
    scenario({'r1': 'H1'}, go)


def test_resume_takes_the_pause_wish_back_and_needs_the_robot():
    async def go(sim):
        mid = sim.new(wait(100))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=5)
        sim.gw.offline = {'r1'}
        sim.feed()
        await sim.pause(mid)
        await sim.resume(mid)
        assert sim.m(mid)['wish'] is None
        sim.gw.offline = set()
        await sim.until(lambda: False, limit=5)
        assert sim.state(mid) == 'running' and not sim.paused('r1')
        await sim.pause(mid)
        sim.gw.offline = {'r1'}
        sim.feed()
        with pytest.raises(MissionRefused, match="r1 can't be reached"):
            await sim.resume(mid)
    scenario({'r1': 'H1'}, go)


# -- reports ---------------------------------------------------------------------------------------

def test_a_live_mission_c2_does_not_know_is_cancelled():
    async def go(sim):
        sim.execs['r1'].command('start', {'mission_id': 'm_x', 'label': 'Ghost',
                                          'blocks': [wait(100)]})
        assert await sim.until(lambda: sim.execs['r1'].view()['state'] == 'cancelled', limit=5)
        assert await sim.until(lambda: not list(sim.execs['r1']._all), limit=5)
    scenario({'r1': 'H1'}, go)


def test_old_reports_are_ignored_and_events_added_once():
    async def go(sim):
        kept = []
        report = sim.eng.report
        sim.eng.report = lambda rid, d: (kept.append(d), report(rid, d))
        mid = sim.new(b('notify', text='One'), b('notify', text='Two'), wait(100))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=5)
        acks = []
        sim.gw.publish = lambda _r, kind, a: acks.append((kind, a['seq']))
        for d in kept:
            report('r1', d)
        assert acks == [('mission_ack', d['seq']) for d in kept]
        assert sim.said(mid).count('One') == 1 and sim.said(mid).count('Two') == 1
        assert sim.m(mid)['at'] == kept[-1]['at']
        for bad in ({}, {'mission_id': mid, 'seq': 'x'}, {'mission_id': mid, 'seq': 999},
                    {**kept[-1], 'seq': 999, 'events': [{'n': 99}]}):
            report('r1', bad)
        assert sim.state(mid) == 'running' and len(acks) == len(kept)
    scenario({'r1': 'H1'}, go)


def test_a_wrong_robot_clock_is_corrected():
    async def go(sim):
        sim.clocks['r1'] = -1e6
        mid = sim.new(photos(), wait(30))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=10)
        m = sim.m(mid)
        assert 0 <= m['until'] - sim.t <= 31 and 0 <= m['shots'][0]['at'] <= sim.t
        assert all(-1 <= e['at'] <= sim.t for e in m['events'])
        assert m['events'][0]['text'] == 'Created'
    scenario({'r1': 'P1'}, go)


# -- routes --------------------------------------------------------------------------------------------

def test_a_route_c2_cannot_plan_reaches_the_robot():
    async def go(sim):
        mid = sim.new(goto('P1', 'skip'), goto('H1', 'intervene'), robot='r1')
        plan = sim.ex._preview

        def none(view, pin):
            graph, pv = plan(view, pin)
            return graph, {k: {**v, 'ok': False, 'reason': 'No way there'} if isinstance(v, dict)
                           and 'ok' in v else v for k, v in pv.items()}
        assert await sim.until(lambda: sim.m(mid)['robot_id'])
        sim.ex._preview = none
        assert await sim.until(lambda: sim.state(mid) == 'paused', limit=20), sim.said(mid)
        assert 'skipped: No way there' in sim.said(mid) or 'Arrived at P1' in sim.said(mid)
    scenario({'r1': 'T'}, go)


def test_a_route_lost_on_the_way_is_sent_again():
    async def go(sim):
        sim.gw.lose('navplan', 'navplan reply')
        mid = sim.new(goto('P1'), wait(1))
        assert await sim.until(lambda: sim.state(mid) == 'completed'), sim.said(mid)
        assert 'failed' not in sim.said(mid)
    scenario({'r1': 'H1'}, go)


def test_a_resend_waits_for_a_status_from_after_the_loss():
    async def go(sim):
        mid = sim.new(goto('P1'), wait(1))
        sim.gw.lose('navplan reply')
        feed, left = sim.registry.on_status, [10]

        def on_status(rid, status, at):         # still idle for 2 s once the robot has the route
            if left[0] and any(kind == 'navplan' for _, kind, _ in sim.gw.calls):
                left[0] -= 1
                status = {**status, 'navigation_state': 'idle'}
            feed(rid, status, at)
        sim.registry.on_status = on_status
        assert await sim.until(lambda: sim.state(mid) in ('completed', 'paused')), sim.said(mid)
        assert sim.state(mid) == 'completed', sim.said(mid)
    scenario({'r1': 'H1'}, go)


def test_a_robot_that_misses_its_arrival_is_told():
    async def go(sim):
        mid = sim.new(goto('P1'), wait(1))
        assert await sim.until(driving(sim))
        ex = sim.execs['r1']
        ex._m['leg'] = None                        # its note of the route is gone
        real, ex._leg = ex._leg, lambda a: (real(a), ex._m.update(leg=None))[0]
        assert await sim.until(lambda: sim.state(mid) == 'completed'), sim.said(mid)
        assert sim.near('r1', 'P1')
    scenario({'r1': 'H1'}, go)


# -- restarts --------------------------------------------------------------------------------------------

def test_robot_restart_mid_route_asks_for_help():
    async def go(sim):
        mid = sim.new(goto('P1'), wait(1))
        assert await sim.until(driving(sim))
        sim.boot('r1')
        assert await sim.until(lambda: sim.state(mid) == 'paused', limit=10)
        assert sim.m(mid)['need']['kind'] == 'restart'
        assert await sim.until(lambda: sim.nav('r1') != 'navigating', limit=5)
        await sim.resume(mid)
        assert await sim.until(lambda: sim.state(mid) == 'completed'), sim.said(mid)
    scenario({'r1': 'H1'}, go)


def test_a_robot_that_lost_the_mission_fails_it():
    async def go(sim):
        mid = sim.new(wait(100))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=5)
        sim.gw.offline = {'r1'}
        await sim.until(lambda: False, limit=2)
        sim.disk = sim.disk / 'new'
        sim.boot('r1')
        sim.gw.offline = set()
        assert await sim.until(lambda: sim.state(mid) == 'failed', limit=10)
        assert 'no longer has this mission' in sim.m(mid)['message']
    scenario({'r1': 'H1'}, go)


def test_anomaly_offline_stops_the_robot_at_once():
    async def go(sim):
        mid = sim.new(va(lane=[sound('siren', 'until_resolved'), photos()]), goto('P1'))
        assert await sim.until(driving(sim))
        sim.gw.offline = {'r1'}
        sim.anomaly('r1', 'a')
        await sim.until(lambda: False, limit=5)
        assert sim.nav('r1') == 'canceled' and sim.sent('sound')[-1]['clip'] == 'siren'
        assert sim.state(mid) == 'running'          # C2 can't know yet
        sim.gw.offline = set()
        assert await sim.until(lambda: sim.state(mid) == 'paused', limit=5)
        m = sim.m(mid)
        assert m['need']['kind'] == 'anomaly' and m['need']['text'] == m['message']
        assert 'Intrusion detected at bay (' in m['message'] and m['anomalies'][0]['place']
        await sim.resume(mid)
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        assert sim.sent('sound')[-1]['on'] is False
    scenario({'r1': 'H1'}, go)


def test_no_route_is_driven_when_it_crosses_an_anomaly():
    async def go(sim):
        sim.gw.gate = asyncio.Event()
        mid = sim.new(va(), goto('P1'))
        assert await sim.until(lambda: sim.sent('navplan'), limit=10)
        sim.anomaly('r1', 'a')
        sim.gw.gate.set()
        at = sim.pose('r1')
        await sim.until(lambda: False, limit=20)
        assert sim.pose('r1') == at and sim.m(mid)['need']['kind'] == 'anomaly'
    scenario({'r1': 'H1'}, go)


# -- clocks ------------------------------------------------------------------------------------

def in_order(sim, mid, since):
    m = sim.m(mid)
    at = [e['at'] for e in m['events']]
    return at == sorted(at) and all(since <= x <= sim.t for x in at + [
        s['at'] for s in m['shots']]) and m['events'][0]['text'] == 'Created'


def test_clock_set_right_while_offline():
    async def go(sim):
        start = sim.t
        sim.clocks['r1'] = -432000.0
        mid = sim.new(wait(5), photos(), wait(5), photos(), wait(100))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=5)
        sim.gw.offline = {'r1'}
        await sim.until(lambda: False, limit=20)
        sim.clocks['r1'] = 0.0
        sim.gw.offline = set()
        await sim.until(lambda: False, limit=3)
        m = sim.m(mid)
        assert m['done'] == 4 and in_order(sim, mid, start)
        assert 4 < m['shots'][1]['at'] - m['shots'][0]['at'] < 7
        assert 50 < m['until'] - sim.t < 100
    scenario({'r1': 'P1'}, go)


@pytest.mark.parametrize('before, after', [(0.0, -432000.0), (-432000.0, 0.0), (-9e5, -4e5)])
def test_power_cycle_with_another_clock(before, after):
    async def go(sim):
        start = sim.t
        sim.clocks['r1'] = before
        mid = sim.new(wait(5), photos(), wait(100))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=5)
        sim.gw.offline = {'r1'}
        await sim.until(lambda: False, limit=20)
        off = sim.t
        sim.clocks['r1'], sim.power['r1'] = after, 2
        sim.boot('r1')
        sim.gw.offline = set()
        await sim.until(lambda: False, limit=3)
        m = sim.m(mid)
        assert m['need']['kind'] == 'restart' and in_order(sim, mid, start)
        assert start + 4 < m['shots'][0]['at'] < start + 9
        assert off - 1 < m['need']['at'] <= sim.t
    scenario({'r1': 'P1'}, go)


def test_a_report_held_up_on_the_way_does_not_move_the_times():
    async def go(sim):
        mid = sim.new(wait(5), b('notify', text='Here'), wait(100))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=5)
        real, held = sim.eng.report, []
        sim.eng.report = lambda rid, data: held.append((rid, data))
        assert await sim.until(lambda: sim.execs['r1'].view()['done'] == 2, limit=10)
        await sim.until(lambda: held, limit=2)
        at, sim.gw.offline = sim.t, {'r1'}
        await sim.until(lambda: False, limit=55)
        sim.eng.report = real
        for rid, data in held:
            sim.eng.report(rid, data)
        here = next(e for e in sim.m(mid)['events'] if 'Here' in e['text'])
        assert abs(here['at'] - at) < 2
    scenario({'r1': 'P1'}, go)


# -- robot_agent without its executor, power cuts, refusals ------------------------------------

def test_the_executor_comes_up_after_robot_agent():
    async def go(sim):
        mid = sim.new(wait(5), wait(100))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=5)
        sim.gw.offline = {'r1'}
        await sim.until(lambda: False, limit=5)
        sim.gw.no_executor, sim.gw.offline = {'r1'}, set()
        real, sim.execs['r1'].tick = sim.execs['r1'].tick, lambda: None
        await sim.until(lambda: False, limit=5)
        assert sim.state(mid) == 'running'
        sim.execs['r1'].tick = real
        sim.boot('r1')
        sim.gw.no_executor = set()
        assert await sim.until(lambda: sim.state(mid) == 'paused', limit=5)
        assert sim.m(mid)['need']['kind'] == 'restart'
    scenario({'r1': 'P1'}, go)


def test_pause_without_the_executor_stops_the_robot_and_is_kept():
    async def go(sim):
        mid = sim.new(goto('P2'), wait(1))
        assert await sim.until(driving(sim))
        sim.gw.no_executor = {'r1'}
        await sim.pause(mid)
        assert sim.m(mid)['wish'] == 'pause' and 'Pausing as soon as' in sim.said(mid)
        assert await sim.until(lambda: sim.nav('r1') != 'navigating', limit=5)
        assert not await sim.until(driving(sim), limit=10)
        sim.gw.no_executor = set()
        assert await sim.until(lambda: sim.state(mid) == 'paused', limit=5)
    scenario({'r1': 'H1'}, go)


def test_pause_the_robot_says_no_to_is_told():
    async def go(sim):
        mid = sim.new(wait(100))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=5)
        sim.gw.lose(*['report'] * 100)              # C2 has not heard that it ended
        sim.execs['r1'].command('cancel', {'mission_id': mid})
        with pytest.raises(MissionRefused, match='r1 did not pause'):
            await sim.pause(mid)
    scenario({'r1': 'H1'}, go)


def test_power_cut_that_loses_the_last_saves():
    async def go(sim):
        mid = sim.new(wait(3), b('notify', text='x'), wait(100))
        assert await sim.until(lambda: sim.m(mid)['until'], limit=5)
        state = sim.disk / 'r1' / mid / 'state.json'
        old = state.read_text()
        assert await sim.until(lambda: sim.m(mid)['done'] == 2, limit=10)
        state.write_text(old)
        sim.power['r1'] = 2
        sim.boot('r1')
        assert await sim.until(lambda: sim.state(mid) == 'paused', limit=8)
        assert sim.m(mid)['need']['kind'] == 'restart' and 'software restarted' in sim.said(mid)
        await sim.resume(mid)
        assert sim.state(mid) == 'running'
    scenario({'r1': 'H1'}, go)


def test_a_robot_that_always_refuses_does_not_hold_up_the_queue():
    async def go(sim):
        def full(*_a):
            raise PermissionError(13, 'Permission denied')
        sim.execs['r2']._store.folder = full            # r2 is the nearest
        mid = sim.new(goto('P1'))
        assert await sim.until(lambda: sim.state(mid) == 'completed')
        assert sim.m(mid)['robot_id'] == 'r1' and sim.said(mid).count('did not take it') == 1
        only = sim.new(goto('P1'), robot='r2')
        await sim.until(lambda: False, limit=120)
        assert sim.state(only) == 'queued' and 'Permission' in sim.m(only)['queue_why']
        assert sim.said(only).count('r2') <= 2
        assert len([1 for r, k, a in sim.gw.calls
                    if k == 'mission:start' and a['mission_id'] == only]) < 8
    scenario({'r1': 'H1', 'r2': 'T'}, go)


def test_a_dropout_during_map_switch_recovery_is_waited_out(monkeypatch):
    async def go(sim):
        mid = sim.new(goto('P2'), wait(1))
        assert await sim.until(driving(sim))
        run = sim.ex._active['r1']
        monkeypatch.setattr(runs, 'crossing_into',
                            lambda _c, _m: {'rest_stops': run['stops'][-1:]})
        sim.gw.offline = {'r1'}
        sim.feed()
        sim.ex._begin_recovery(run)
        await sim.until(lambda: False, limit=40)
        assert sim.state(mid) == 'running' and run['state'] == 'recovering'
        sim.gw.offline = set()
        await sim.until(lambda: run['state'] != 'recovering', limit=30)
        assert 'offline' not in run['message'] and 'offline' not in sim.m(mid)['message']
    scenario({'r1': 'H1'}, go)
