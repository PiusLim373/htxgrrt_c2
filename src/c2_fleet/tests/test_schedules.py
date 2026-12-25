"""Schedule times and starting missions from them."""

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from c2_fleet.missions import MissionRefused
from c2_fleet.schedules import BadSchedule, Scheduler, clean_when, occurrences

TZ = ZoneInfo('Asia/Singapore')


def at(text):
    return datetime.fromisoformat(text).replace(tzinfo=TZ).timestamp()


def when(**kw):
    return clean_when({'repeat': 'daily', 'from': '2026-12-24', 'time': '09:00', **kw})


def times(w, a, b):
    return [datetime.fromtimestamp(t, TZ).strftime('%m-%d %H:%M')
            for t in occurrences(w, at(a), at(b), TZ)]


def test_daily_weekly_monthly_once():
    assert times(when(), '2026-12-20T00:00', '2026-12-26T09:00') == ['12-24 09:00', '12-25 09:00']
    assert times(when(until='2026-12-24'), '2026-12-20T00:00', '2027-01-01T00:00') == ['12-24 09:00']
    # 28 Dec 2026 is a Monday
    assert times(when(repeat='weekly', days=[0, 2]), '2026-12-24T00:00', '2027-01-01T00:00') == \
        ['12-28 09:00', '12-30 09:00']
    assert times(when(repeat='monthly', days=[31]), '2026-12-24T00:00', '2027-04-01T00:00') == \
        ['12-31 09:00', '01-31 09:00', '03-31 09:00']
    assert times(when(repeat='once'), '2026-12-01T00:00', '2027-12-01T00:00') == ['12-24 09:00']


def test_every_so_many_minutes():
    w = when(every_min=30, to_time='10:15')
    assert times(w, '2026-12-24T00:00', '2026-12-25T00:00') == \
        ['12-24 09:00', '12-24 09:30', '12-24 10:00']


@pytest.mark.parametrize('bad', [
    {'repeat': 'hourly'}, {'from': ''}, {'time': '9'}, {'until': '2026-12-01'},
    {'repeat': 'weekly'}, {'repeat': 'weekly', 'days': [7]}, {'repeat': 'monthly', 'days': [0]},
    {'every_min': 1, 'to_time': '10:00'}, {'every_min': 30, 'to_time': '09:00'}])
def test_bad_times(bad):
    with pytest.raises(BadSchedule):
        when(**bad)


class Engine:
    def __init__(self):
        self.made, self.going, self.refuse = [], None, None

    def going_for(self, _sid):
        return self.going

    def create(self, workflow_id, pins, robot_id, priority, schedule_id):
        if self.refuse:
            raise MissionRefused(self.refuse)
        self.made.append((workflow_id, pins, robot_id, priority, schedule_id))
        return {'mission_id': 'm_1', 'name': 'Patrol', 'no': 1}


class Log:
    def __init__(self):
        self.lines = []

    def add(self, _rid, severity, _kind, message, **_kw):
        self.lines.append((severity, message))


@pytest.fixture
def rig():
    class R:
        t = at('2026-12-24T08:59')
    R.engine, R.log = Engine(), Log()
    R.s = Scheduler(R.engine, TZ, clock=lambda: R.t, event_log=R.log)
    R.s.load()
    R.id = R.s.save(None, {'name': 'Morning', 'workflow_id': 'w_1', 'pins': {'b': 'p1'},
                           'robot_id': None, 'priority': 50,
                           'when': {'repeat': 'daily', 'from': '2026-12-24', 'time': '09:00'}})['id']
    return R


def go(r, text):
    r.t = at(text)
    r.s.tick()


def test_starts_once_at_its_time(rig):
    go(rig, '2026-12-24T08:59:59')
    assert not rig.engine.made
    go(rig, '2026-12-24T09:00:01')
    go(rig, '2026-12-24T09:00:02')
    assert rig.engine.made == [('w_1', {'b': 'p1'}, None, 50, rig.id)]
    v = rig.s.list()[0]
    assert v['last']['mission_id'] == 'm_1' and v['next'] == at('2026-12-25T09:00')


def test_not_started_and_why(rig):
    rig.engine.going = {'name': 'Patrol', 'no': 7}
    go(rig, '2026-12-24T09:00:01')
    assert 'Patrol #7' in rig.s.list()[0]['last']['why']
    rig.engine.going, rig.engine.refuse = None, 'Patrol belongs to a graph that is not active.'
    go(rig, '2026-12-25T09:00:01')
    assert rig.s.list()[0]['last']['why'] == rig.engine.refuse
    rig.engine.refuse = None
    go(rig, '2026-12-26T11:00')   # far too late
    assert not rig.engine.made and rig.log.lines[-1][0] == 'warning'


def test_skip_one_and_switch_off(rig):
    rig.s.skip(rig.id, at('2026-12-24T09:00'))
    cal = rig.s.calendar(at('2026-12-24T00:00'), at('2026-12-26T00:00'))
    assert [c['skipped'] for c in cal] == [True, False]
    go(rig, '2026-12-24T09:00:01')
    assert not rig.engine.made
    with pytest.raises(BadSchedule):
        rig.s.skip(rig.id, at('2026-12-25T10:00'))
    v = rig.s.list()[0]
    rig.s.save(rig.id, {**v, 'enabled': False})
    go(rig, '2026-12-25T09:00:01')
    assert not rig.engine.made and rig.s.list()[0]['next'] is None
