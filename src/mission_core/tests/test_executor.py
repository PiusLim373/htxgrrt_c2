"""Running a mission on the robot: skills, routes, failures, pausing."""

from concurrent.futures import Future

import pytest

from fake_robot import b, goto, photos, sound, va, wait


# -- local skills ---------------------------------------------------------------------

def test_local_skills_run_to_the_end_with_the_link_down(rig):
    assert rig.start(va(), b('repeat', [photos(), wait()], times=2), b('notify', text='Hi'),
                     sound(play='once'), va(on=False))[0]
    rig.link.up = False
    rig.run(20)
    assert rig.m['state'] == 'completed' and rig.m['done'] == 8
    assert rig.robot.names() == ['va', 'photos', 'photos', 'sound', 'va']
    assert rig.link.reports == []


def test_missing_skill_is_skipped_with_a_warning(rig):
    rig.skills = ('va',)
    rig.boot()
    rig.begin(sound(), wait())
    rig.run(3)
    assert rig.m['state'] == 'completed' and not rig.robot.names('sound')
    assert 'no sound yet: skipped' in rig.said()


# -- routes ---------------------------------------------------------------------------

def test_goto_wants_a_route_and_waits(rig):
    rig.begin(goto())
    rig.run(600)
    assert rig.m['state'] == 'running'
    assert rig.m['want'] == {'visit': 1, 'block_id': rig.m['at']}


def test_a_part_that_is_not_the_last_is_no_arrival(rig):
    rig.begin(goto(), photos())
    assert rig.leg(11, last=False)[0]
    rig.arrive()
    assert rig.m['done'] == 0
    assert rig.leg(12)[0]
    rig.run(2)
    assert rig.m['done'] == 0
    rig.arrive()
    assert rig.m['state'] == 'completed' and rig.robot.names('photos')


def test_last_part_completed_starts_the_next_skill_offline(rig):
    rig.begin(goto(), photos(), goto())
    rig.leg(11)
    rig.link.up = False
    rig.arrive()
    assert rig.robot.names('photos') and rig.m['want']['visit'] == 2
    assert 'C2' in rig.m['waiting']


def test_leg_for_an_old_visit_is_refused(rig):
    rig.begin(goto(), goto())
    rig.leg(11)
    rig.arrive()
    assert not rig.leg(12, visit=1)[0] and rig.leg(13, visit=2)[0]


def test_leg_while_paused_is_refused(rig):
    rig.begin(goto())
    rig.op('pause')
    assert not rig.leg(11, visit=1)[0]


def test_leg_driven_while_paused_is_stopped_until_it_stops(rig):
    rig.begin(goto())
    rig.leg(11, drive=False)      # taken, but the robot starts driving only later
    rig.op('pause')
    rig.run(1)
    assert not rig.robot.names('stop')
    rig.robot.stops = False
    rig.robot.navplan.update(navplan_id=11, status='executing')
    rig.run(4)
    assert len(rig.robot.names('stop')) in (3, 4, 5)
    rig.robot.stops = True
    rig.run(2)
    n = len(rig.robot.names('stop'))
    rig.run(5)
    assert len(rig.robot.names('stop')) == n


def test_leg_over_ok_and_for_an_old_visit(rig):
    rig.begin(goto(), goto())
    rig.op('leg_over', visit=1, ok=True, message='Already at P1')
    rig.run(1)
    assert rig.visit == 2 and 'Already at P1' in rig.said()
    rig.op('leg_over', visit=1, ok=False, message='late')
    rig.run(1)
    assert rig.m['state'] == 'running' and rig.visit == 2


# -- failures ---------------------------------------------------------------------------

@pytest.mark.parametrize('on_fail, state', [('intervene', 'paused'), ('skip', 'completed'),
                                            ('fail', 'failed')])
def test_leg_over_failed(rig, on_fail, state):
    rig.begin(goto(on_fail))
    rig.op('leg_over', visit=1, ok=False, message='no way through')
    rig.run(1)
    assert rig.m['state'] == state
    if state != 'completed':
        assert rig.m['message'] == 'Go to P1 failed: no way through'


def test_retry_once_then_ask(rig):
    rig.robot.fail = {'photos': 'no camera'}
    rig.begin(photos('retry'), wait())
    assert rig.m['need']['kind'] == 'failed' and len(rig.robot.names('photos')) == 2
    rig.op('resume')
    rig.run(1)
    assert rig.m['state'] == 'paused' and len(rig.robot.names('photos')) == 4
    rig.op('resume', skip=True)
    rig.run(3)
    assert rig.m['state'] == 'completed'
    assert list(rig.m['steps'].values()) == ['skipped', 'done']


def test_goto_is_retried_as_a_new_visit(rig):
    rig.begin(goto('retry'))
    rig.op('leg_over', visit=1, ok=False, message='x')
    rig.run(1)
    assert rig.m['state'] == 'running' and rig.visit == 2


# -- the operator ------------------------------------------------------------------------

def test_ask_waits_and_resume_continues(rig):
    rig.begin(b('ask', text='Door open?'), wait())
    rig.run(60)
    assert rig.m['need']['kind'] == 'ask' and rig.m['need']['text'] == 'Door open?'
    assert rig.op('resume')[0]
    rig.run(3)
    assert rig.m['state'] == 'completed' and set(rig.m['steps'].values()) == {'done'}


def test_pause_pauses_the_robot_and_resume_does_the_skill_again(rig):
    rig.begin(goto())
    rig.leg(11)
    assert rig.op('pause')[0]
    rig.run(1)
    assert rig.robot.navplan == {'navplan_id': 11, 'status': 'cancelled', 'paused': True}
    assert rig.m['state'] == 'paused' and rig.m['held'] and rig.m['want'] is None
    assert rig.op('resume')[0]
    rig.run(1)
    assert not rig.robot.navplan['paused'] and rig.visit == 2


def test_resume_fails_when_the_robot_does_not_unpause(rig):
    rig.begin(goto())
    rig.op('pause')
    rig.robot.fail = {'pause': 'not walking'}
    assert rig.op('resume') == (False, "can't be unpaused: not walking")
    assert rig.m['state'] == 'paused' and rig.m['held']


def test_a_robot_that_does_not_pause_is_reported_and_still_stopped(rig):
    rig.begin(goto())
    rig.leg(11)
    rig.robot.fail = {'pause': 'broke'}
    rig.op('pause')
    rig.run(1)
    assert 'did not pause: broke' in rig.said() and rig.robot.names('stop')


def test_paused_by_hand_on_the_way_is_shown(rig):
    rig.begin(goto())
    rig.leg(11)
    rig.robot.navplan['paused'] = True
    rig.run(1)
    assert 'unpause' in rig.m['waiting']
    rig.robot.navplan['paused'] = False
    rig.run(1)
    assert rig.m['waiting'] == ''


# -- ending --------------------------------------------------------------------------------

def test_cancel_turns_va_and_sound_off_and_stops(rig):
    rig.begin(va(), sound(), goto())
    rig.leg(11)
    rig.op('cancel', why='Cancelled by the operator')
    rig.run(1)
    assert rig.m['state'] == 'cancelled' and rig.robot.navplan['status'] == 'cancelled'
    assert ('va', False, ()) in rig.robot.calls and ('sound', False, '', '') in rig.robot.calls


def test_completed_turns_nothing_off(rig):
    rig.begin(va(), sound())
    rig.run(3)
    assert rig.m['state'] == 'completed' and rig.robot.names('va', 'sound') == ['va', 'sound']


def test_one_mission_at_a_time_and_start_twice(rig):
    first = wait(100)
    rig.begin(first)
    assert rig.start(first)[0]
    ok, why = rig.start(wait(), mission_id='m_2')
    assert not ok and 'Patrol #1' in why
    assert not rig.op('pause', mission_id='m_2')[0]
    rig.op('cancel')
    assert rig.op('cancel', mission_id='m_9')[0]     # nothing to do is fine
    rig.run(1)
    assert rig.start(wait(), mission_id='m_2')[0]


def test_bad_commands_are_refused(rig):
    assert not rig.op('nonsense')[0]
    assert not rig.op('start', label='x', blocks='nope')[0]


def test_a_running_mission_does_not_stop_its_own_route(rig):
    rig.begin(goto())
    rig.leg(11)
    rig.run(20)
    assert not rig.robot.names('stop')


def test_have(rig):
    assert not rig.op('have')[0]
    rig.begin(wait(1000))
    assert rig.op('have')[0]
    rig.boot()
    assert rig.op('have')[0]


def test_pause_meant_for_an_old_visit_does_nothing(rig):
    rig.begin(goto(), goto())
    rig.leg(11)
    rig.arrive()
    assert rig.op('pause', visit=1)[0] and rig.m['state'] == 'running'
    assert rig.op('pause', visit=2, why='From the Dashboard')[0]
    assert rig.m['state'] == 'paused' and rig.m['message'] == 'From the Dashboard'


def test_the_next_mission_waits_until_the_last_one_is_switched_off(rig):
    rig.begin(va(), wait(1000))
    slow = Future()
    plain = rig.robot.va
    rig.robot.va = lambda on, detect: (plain(on, detect), slow)[1] if not on else plain(on, detect)
    rig.op('cancel')
    rig.start(va(), wait(1000), mission_id='m_2')
    rig.run(1)
    assert [c[1] for c in rig.robot.calls if c[0] == 'va'] == [True, False]
    slow.set_result((True, 'ok'))
    rig.run(1)
    assert [c[1] for c in rig.robot.calls if c[0] == 'va'] == [True, False, True]
