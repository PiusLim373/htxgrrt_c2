"""Which skill each line of the log belongs to, and which lap of a repeat."""

from fake_robot import b, goto, photos, sound, va, wait


def lines(rig, *keys):
    """{text: the asked fields} of every event reported."""
    out = {}
    for r in rig.link.reports:
        for e in r['events']:
            out.setdefault(e['text'], tuple(e[k] for k in keys))
    return out


def test_lines_of_the_mission_itself_belong_to_no_skill(rig):
    w = wait()
    rig.begin(w)
    rig.run(3)
    said = lines(rig, 'block_id')
    assert said['Mission received'] == said['Completed'] == (None,)
    assert said['Waiting 1 s'] == said['Waited 1 s'] == (w['id'],)


def test_the_anomaly_lane_logs_under_its_own_skills(rig):
    siren, shot, go = sound(), photos(), goto()
    watch = va(lane=[siren, shot])
    rig.begin(watch, go)
    rig.ex.anomaly({'id': 'a', 'kind': 'intrusion'})
    rig.run(2)
    said = lines(rig, 'block_id', 'also')
    assert said['Request intervention: Intrusion detected'] == (watch['id'], [go['id']])
    assert said['Sound on'] == (siren['id'], []) and said['1 photo taken'] == (shot['id'], [])
    assert rig.m['need']['va'] == watch['id'] and rig.m['need']['block_id'] == go['id']
    rig.op('resume', why='  False positive ')
    rig.run(1)
    said = lines(rig, 'block_id', 'also')
    assert said['Retried by the operator: False positive'] == (go['id'], [watch['id']])


def test_what_the_operator_did_and_why(rig):
    ask, first, last = b('ask', text='Door open?'), photos('intervene'), photos('intervene')
    rig.robot.fail = {'photos': 'broke'}
    rig.begin(ask, first, last)
    rig.op('resume')
    rig.run(1)
    rig.op('resume', skip=True, why='Checked')
    rig.run(1)
    rig.op('resume', why='x' * 500)
    rig.run(1)
    said = lines(rig, 'block_id')
    assert said['Continued by the operator'] == (ask['id'],)
    assert said['Take photos skipped by the operator: Checked'] == (first['id'],)
    assert said['Retried by the operator: ' + 'x' * 200] == (last['id'],)


def test_resuming_after_a_pause_is_no_retry(rig):
    rig.begin(goto())
    rig.op('pause')
    rig.op('resume')
    rig.run(1)
    assert 'Resumed: Go to P1' in rig.said() and 'Retried' not in rig.said()


def test_cancelled_while_it_needed_someone(rig):
    watch, go = va(), goto()
    rig.begin(watch, go)
    rig.ex.anomaly({'id': 'a', 'kind': 'intrusion'})
    rig.op('cancel', why='Cancelled by the operator: Testing')
    rig.run(1)
    assert lines(rig, 'block_id', 'also')['Cancelled by the operator: Testing'] == (
        None, [go['id'], watch['id']])


def test_laps(rig):
    note, inner = b('notify', text='Hi'), wait()
    small = b('repeat', [inner], times=2)
    big = b('repeat', [note, small], times=2)
    rig.begin(big, wait(2))
    rig.run(12)
    assert rig.m['state'] == 'completed'
    seen = {}
    for r in rig.link.reports:
        for e in r['events']:
            seen[e['n']] = (e['block_id'], e['text'], e['laps'])
    seen = [seen[n] for n in sorted(seen)]
    assert [(t, n) for i, t, n in seen if i == big['id']] == [('Lap 1 of 2', [1]),
                                                              ('Lap 2 of 2', [2])]
    assert [n for i, _t, n in seen if i == small['id']] == [[1, 1], [1, 2], [2, 1], [2, 2]]
    assert [n for i, _t, n in seen if i == note['id']] == [[1], [2]]
    assert [n for i, t, n in seen if i == inner['id'] and 'Waited' in t] == [
        [1, 1], [1, 2], [2, 1], [2, 2]]
    assert seen[-1] == (None, 'Completed', [])


def test_a_lap_is_told_once_when_its_first_skill_is_done_again(rig):
    rig.begin(b('repeat', [goto()], times=2))
    rig.op('pause')
    rig.op('resume')
    rig.run(1)
    assert rig.said().count('Lap 1 of 2') == 1
