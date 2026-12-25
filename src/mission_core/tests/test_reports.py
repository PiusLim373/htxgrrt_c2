"""What C2 hears, and when; files; restarts."""

import json
import os

from fake_robot import b, goto, photos, sound, va, wait


def test_report_on_change_and_every_5_s_until_confirmed(rig):
    rig.begin(wait(1000))
    n = len(rig.link.reports)
    assert n >= 1
    rig.run(11)
    assert len(rig.link.reports) == n + 2
    last = rig.link.reports[-1]
    rig.ex.ack('m_1', last['seq'])
    rig.run(20)
    assert len(rig.link.reports) == n + 2
    assert last['state'] == 'running' and last['sent_at'] <= rig.t


def test_reconnect_sends_at_once(rig):
    rig.begin(wait(1), wait(1000))
    rig.link.up = False
    rig.run(4)
    n = len(rig.link.reports)
    rig.link.up = True
    rig.run(0.2)
    assert len(rig.link.reports) == n + 1 and rig.link.reports[-1]['done'] == 1


def test_events_repeat_until_confirmed(rig):
    rig.begin(b('notify', text='One'), wait(3), b('notify', text='Two'), wait(1000))
    first = rig.link.reports[-1]
    assert 'One' in [e['text'] for e in first['events']]
    rig.run(4)
    rig.ex.ack('m_1', first['seq'])      # an old one: the newer event stays
    rig.run(6)
    texts = [e['text'] for e in rig.link.reports[-1]['events']]
    assert 'One' not in texts and 'Two' in texts
    assert next(e for e in rig.link.reports[-1]['events'] if e['text'] == 'Two')['notice']


def test_uploads_wait_for_the_link_and_retry(rig):
    rig.link.up = False
    rig.begin(photos(), photos(), wait(1000))
    rig.run(5)
    assert rig.link.uploads == []
    rig.link.up, rig.link.answer = True, 'retry'
    rig.link.confirm = rig.ex
    rig.run(40)
    assert rig.link.uploads == ['shot_1'] * 4       # at 0, 5, 15, 35 s
    rig.link.answer = 'saved'
    rig.run(45)
    assert rig.link.uploads[-2:] == ['shot_1', 'shot_2']
    assert rig.m['uploads'] == []


def test_refused_upload_is_dropped(rig):
    rig.link.answer, rig.link.confirm = 'refused', rig.ex
    rig.begin(photos(), wait(1000))
    rig.run(20)
    assert rig.link.uploads == ['shot_1'] and rig.m['uploads'] == []


def test_restart_asks_for_intervention_then_goes_on(rig):
    rig.begin(va(), sound('announcement'), goto(), wait())
    rig.leg(11)
    rig.robot.calls.clear()
    rig.robot.watching = False
    rig.boot()
    rig.run(2)
    m = rig.m
    assert m['state'] == 'paused' and m['need']['kind'] == 'restart' and m['done'] == 2
    assert rig.robot.names('stop')                  # the route must not go on by itself
    assert ('va', True, ('intrusion',)) in rig.robot.calls
    assert rig.op('resume')[0]
    rig.run(1)
    assert ('sound', True, 'announcement', 'loop') in rig.robot.calls
    assert rig.visit == 2


def test_paused_mission_stays_as_it_was_over_a_restart(rig):
    rig.begin(b('ask', text='Door?'), wait())
    rig.boot()
    rig.run(1)
    assert rig.m['need']['kind'] == 'ask'
    rig.op('resume')
    rig.run(3)
    assert rig.m['state'] == 'completed'


def test_ended_mission_is_reported_after_a_restart_then_forgotten(rig):
    rig.link.up = False
    rig.begin(photos())
    rig.run(2)
    rig.boot()
    rig.link.up = True
    rig.run(2)
    last = rig.link.reports[-1]
    assert last['state'] == 'completed' and len(last['shots']) == 1
    assert list(rig.root.iterdir())                  # not confirmed yet
    assert rig.link.uploads == []                    # C2 must know the shot first
    rig.ex.ack('m_1', last['seq'])
    rig.run(1)
    assert rig.link.uploads == ['shot_1']
    assert list(rig.root.iterdir()) == []
    n = len(rig.link.reports)
    rig.run(20)
    assert len(rig.link.reports) == n


def test_folder_stays_until_the_photos_are_up(rig):
    rig.link.answer = 'retry'
    rig.begin(photos())
    rig.run(3)
    rig.ex.ack('m_1', rig.link.reports[-1]['seq'])
    rig.run(2)
    assert list(rig.root.iterdir())
    rig.link.answer = 'saved'
    rig.run(30)
    rig.ex.ack('m_1', rig.link.reports[-1]['seq'])
    rig.run(1)
    assert list(rig.root.iterdir()) == []


def test_cancelled_just_before_a_restart_still_turns_va_off(rig):
    rig.begin(va(), wait(1000))
    rig.ex.command('cancel', {'mission_id': 'm_1', 'why': 'x'})   # no tick after it
    rig.robot.calls.clear()
    rig.boot()
    rig.run(1)
    assert ('va', False, ()) in rig.robot.calls


def test_disk_trouble_does_not_stop_the_mission(rig):
    rig.begin(wait(2), b('notify', text='x'))
    rig.ex._store.save = lambda _m: (_ for _ in ()).throw(OSError('disk full'))
    rig.run(5)
    assert rig.m['state'] == 'completed'


def test_reconnect_repeats_an_unconfirmed_report_at_once(rig):
    rig.begin(wait(1000))
    rig.run(0.4)
    n = len(rig.link.reports)
    rig.link.up = False
    rig.run(0.4)
    rig.link.up = True
    rig.run(0.2)
    assert len(rig.link.reports) == n + 1


# -- clocks, power cuts ----------------------------------------------------------------------

def test_a_clock_set_right_moves_what_was_already_noted(rig):
    rig.wrong = -432000.0
    rig.boot()
    rig.link.up = False
    rig.begin(wait(5), photos(), wait(100))
    rig.run(10)
    assert rig.m['need'] is None and rig.m['done'] == 2
    until = rig.m['until']
    rig.wrong = 0.0                                  # the network time is back
    rig.run(1)
    assert rig.m['done'] == 2                        # the wait is still going on
    assert abs(rig.m['until'] - until - 432000) < 1
    rig.link.up = True
    rig.run(1)
    r = rig.link.reports[-1]
    assert all(1000 <= x['at'] <= rig.t for x in r['events'] + r['shots'])
    assert {x['clock'] for x in r['events'] + r['shots']} == {r['clock']}


def test_a_clock_set_back_does_not_hold_up_a_stop(rig):
    rig.begin(va(), goto(), wait())
    rig.leg(1)
    rig.op('pause')
    rig.run(2)
    assert rig.op('resume')[0]
    rig.leg(2)
    rig.wrong = -600.0
    rig.robot.calls.clear()
    rig.ex.anomaly({'id': 'x', 'kind': 'intrusion', 'score': 1, 'image': ''})
    rig.run(1)
    assert rig.robot.names('stop') and rig.robot.navplan['status'] == 'cancelled'


def test_a_new_stop_does_not_wait_for_the_last_one(rig):
    rig.begin(goto(), wait())
    rig.leg(1)
    rig.op('pause')
    rig.op('resume')
    rig.leg(2)
    rig.robot.calls.clear()
    rig.ex.command('pause', {'mission_id': 'm_1'})
    rig.run(0.2)
    assert rig.robot.names('stop') == ['stop']


def test_what_an_earlier_boot_noted_keeps_that_clock(rig):
    rig.link.up = False
    rig.begin(photos(), wait(100))
    rig.run(3)
    rig.power, rig.wrong = 2, -432000.0
    rig.boot()
    rig.link.up = True
    rig.run(1)
    r = rig.link.reports[-1]
    assert r['shots'][0]['clock'] != r['clock'] and r['shots'][0]['at'] > 900
    assert r['events'][-1]['clock'] == r['clock'] and r['events'][-1]['at'] < 0


def test_the_same_clock_after_a_restart_of_the_process(rig):
    rig.link.up = False
    rig.begin(photos(), wait(100))
    rig.wrong = 7200.0                               # set while the process was down
    rig.boot()
    rig.link.up = True
    rig.run(1)
    r = rig.link.reports[-1]
    assert {x['clock'] for x in r['events'] + r['shots']} == {r['clock']}
    assert all(8200 <= x['at'] <= rig.t + 7200 for x in r['events'] + r['shots'])


def test_after_a_power_cut_c2_does_not_take_the_reports_for_old_ones(rig):
    state = rig.root / 'm_1' / 'state.json'
    rig.begin(wait(2), b('notify', text='x'), wait(100))
    old = state.read_text()
    rig.run(3)
    told = rig.link.reports[-1]
    rig.ex.ack('m_1', told['seq'])
    state.write_text(old)                            # the last saves never reached the disk
    rig.power += 1
    rig.boot()
    rig.run(1)
    last = rig.link.reports[-1]
    assert last['seq'] > told['seq'] and last['need']['kind'] == 'restart'
    assert last['events'][-1]['n'] > max(e['n'] for e in told['events'])


def test_the_folder_is_synced_too(rig, monkeypatch):
    synced, real = [], os.fsync
    monkeypatch.setattr(os, 'fsync', lambda fd: (
        synced.append(os.readlink(f'/proc/self/fd/{fd}')), real(fd))[1])
    rig.begin(wait(1))
    assert str(rig.root / 'm_1') in synced and str(rig.root) in synced


def test_a_state_file_from_an_older_version_or_a_useless_one(rig):
    rig.begin(wait(100))
    path = rig.root / 'm_1' / 'state.json'
    m = json.loads(path.read_text())
    del m['quiet'], m['seen'], m['uploads']
    path.write_text(json.dumps(m))
    (rig.root / 'm_2').mkdir()
    (rig.root / 'm_2' / 'state.json').write_text('{"mission_id": "m_2", "state": "running"}')
    rig.boot()
    rig.run(1)
    assert rig.m['mission_id'] == 'm_1' and rig.m['need']['kind'] == 'restart'
    assert (rig.root / 'm_2' / 'state.json.broken').exists()
