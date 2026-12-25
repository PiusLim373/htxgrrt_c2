"""What the robot does on a detection."""

import errno
import os

from fake_robot import b, goto, photos, sound, va, wait


def seen(rig, i='a', kind='intrusion', image=''):
    rig.ex.anomaly({'id': i, 'kind': kind, 'score': 0.9, 'at': rig.t, 'image': image})


def test_ignored_with_va_off_or_another_kind(rig):
    rig.begin(va(), va(on=False), wait(1000))
    seen(rig)
    assert rig.m['anomalies'] == []
    rig.op('cancel')
    rig.start(va(), wait(1000), mission_id='m_2')
    rig.run(1)
    seen(rig, kind='fire')
    assert rig.m['anomalies'] == [] and rig.m['state'] == 'running'


def test_stops_runs_the_lane_and_waits_even_offline(rig):
    rig.begin(va(lane=[sound('siren', 'until_resolved'), photos()]), sound('announcement'),
              goto())
    rig.leg(11)
    rig.link.up = False
    seen(rig)
    seen(rig)                                       # the same one again
    rig.run(2)
    m = rig.m
    assert m['need']['kind'] == 'anomaly' and len(m['anomalies']) == 1
    assert rig.robot.navplan['status'] == 'cancelled' and len(m['shots']) == 1
    assert m['steps'][m['at']] == 'waiting' and m['need']['pose'] == rig.robot.at
    assert rig.robot.calls[-1][0] == 'photos' or ('sound', True, 'siren', 'until_resolved') \
        in rig.robot.calls
    rig.op('resume')
    rig.run(1)
    assert rig.robot.calls[-1] == ('sound', True, 'announcement', 'loop')
    assert rig.m['want']['visit'] == 2


def test_report_only_keeps_going(rig):
    rig.begin(va(then='report', lane=[b('notify', text='Look')]), wait(3), wait(2))
    seen(rig)
    rig.run(1)
    assert rig.m['state'] == 'running' and 'Look' in rig.said()
    rig.run(8)
    assert rig.m['state'] == 'completed' and len(rig.m['anomalies']) == 1


def test_during_a_pause_it_is_recorded_only(rig):
    rig.begin(va(lane=[sound()]), wait(1000))
    rig.op('pause')
    rig.robot.calls.clear()
    seen(rig)
    rig.run(1)
    assert len(rig.m['anomalies']) == 1 and rig.m['need'] is None and rig.robot.calls == []


def test_resolved_while_the_sound_starts(rig):
    rig.begin(va(lane=[photos(), sound('siren', 'until_resolved')]), wait(1000))
    rig.robot.pending = []
    seen(rig)
    rig.run(1)
    rig.op('resume')
    rig.robot.pending[0].set_result((True, 'ok', 1))
    rig.run(1)
    assert not [c for c in rig.robot.calls if c[0] == 'sound' and c[1]]


def test_incident_picture_is_uploaded(rig, tmp_path):
    rig.link.confirm = rig.ex
    rig.begin(va(), wait(1000))
    pic = tmp_path / 'i.jpg'
    pic.write_bytes(b'jpeg')
    seen(rig, image=str(pic))
    seen(rig, 'b', image=str(tmp_path / 'gone.jpg'))
    rig.run(1)
    assert [a['image'] for a in rig.m['anomalies']] == ['incident_1', None]
    assert rig.link.uploads == ['incident_1'] and not pic.exists()


def test_incident_picture_from_another_disk(rig, tmp_path, monkeypatch):
    rig.begin(va(), wait(1000))
    pic = tmp_path / 'i.jpg'
    pic.write_bytes(b'jpeg')

    def refuse(real):
        def move(src, dst, *a, **k):
            if str(src) == str(pic):
                raise OSError(errno.EXDEV, 'Invalid cross-device link')
            return real(src, dst, *a, **k)
        return move
    monkeypatch.setattr(os, 'replace', refuse(os.replace))
    monkeypatch.setattr(os, 'rename', refuse(os.rename))
    seen(rig, image=str(pic))
    assert rig.m['anomalies'][0]['image'] == 'incident_1' and not pic.exists()


def test_va_is_turned_on_again(rig):
    rig.begin(va(), wait(1000))
    rig.robot.watching = None                        # not known: leave it
    rig.run(10)
    assert rig.robot.names('va') == ['va']
    rig.robot.watching = False
    rig.run(1)
    assert rig.robot.names('va') == ['va', 'va'] and rig.robot.watching


def test_unusable_messages_are_ignored(rig):
    rig.begin(va(), wait(1000))
    for bad in ({}, {'kind': 'intrusion', 'score': 'x', 'image': 5}, {'kind': []}):
        rig.ex.anomaly(bad)
    rig.run(1)
    assert len(rig.m['anomalies']) <= 1


def test_switching_va_off_is_not_undone_by_the_guard(rig):
    from concurrent.futures import Future
    rig.begin(va(), wait(8), va(on=False), wait(1000))
    slow = Future()

    def off(on, detect):
        rig.robot.calls.append(('va', on, tuple(detect)))
        rig.robot.watching = on
        return slow
    rig.robot.va = off
    rig.run(9)                       # off already took effect, its answer is still on the way
    slow.set_result((True, 'ok'))
    rig.run(10)
    assert [c[1] for c in rig.robot.calls if c[0] == 'va'] == [True, False]


def test_resolved_before_the_alarm_answered_goes_back_to_the_loop(rig):
    from concurrent.futures import Future
    rig.begin(sound('announcement'), va(lane=[sound('siren', 'until_resolved')]), wait(1000))
    slow, plain = Future(), rig.robot.sound

    def play(on, clip, how):
        out = plain(on, clip, how)
        return slow if clip == 'siren' else out
    rig.robot.sound = play
    seen(rig)
    rig.run(1)
    rig.op('resume')
    slow.set_result((True, 'ok'))
    rig.run(1)
    assert rig.robot.calls[-1] == ('sound', True, 'announcement', 'loop')
    assert not rig.m['alarm']
