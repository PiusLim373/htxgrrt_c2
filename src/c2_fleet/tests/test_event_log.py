import pytest
from pymongo import MongoClient

from c2_fleet.event_log import DEFAULT_RETENTION_DAYS, EventLog, StatusWatcher
from c2_fleet.registry import RobotRegistry
from conftest import MONGO_URL, TEST_DB, port_open, register


class Recorder:
    """Stands in for EventLog: keeps what would be written."""

    def __init__(self):
        self.entries = []

    def add(self, robot_id, severity, kind, message, source='robot', run_id=None, data=None,
            at=None):
        self.entries.append({'robot_id': robot_id, 'severity': severity, 'kind': kind,
                             'message': message, 'source': source, 'run_id': run_id})

    def kinds(self):
        return [(e['kind'], e['severity']) for e in self.entries]

    def messages(self):
        return [e['message'] for e in self.entries]


@pytest.fixture
def db():
    if not port_open(27017):
        pytest.skip('c2_mongo not running')
    client = MongoClient(MONGO_URL, serverSelectionTimeoutMS=2000)
    d = client[TEST_DB]
    for name in ('logs', 'settings'):
        d[name].drop()
    yield d
    for name in ('logs', 'settings'):
        d[name].drop()
    client.close()


def filled(db):
    log = EventLog(db['logs'], db['settings'])
    log.start()
    log.add('go2_01', 'info', 'navigation', 'Navigation: idle to navigating', at=100.0)
    log.add('go2_01', 'warning', 'battery', 'Battery low: 40%', at=200.0)
    log.add('b2_01', 'error', 'connection', 'Offline', at=300.0)
    log.add('go2_01', 'info', 'route', 'Arrived at POI1', source='c2', run_id='r1', at=400.0)
    log.flush()
    return log


# -- store -----------------------------------------------------------------------------

def test_query_newest_first(db):
    log = filled(db)
    out = log.query()
    assert [e['at'] for e in out['entries']] == [400.0, 300.0, 200.0, 100.0]
    assert out['entries'][0]['run_id'] == 'r1' and out['entries'][0]['source'] == 'c2'
    assert out['next'] is None
    log.stop()


@pytest.mark.parametrize('args, ats', [
    ({'robots': ['b2_01']}, [300.0]),
    ({'severities': ['warning', 'error']}, [300.0, 200.0]),
    ({'since': 150.0, 'until': 300.0}, [300.0, 200.0]),
    ({'kinds': ['route']}, [400.0]),
    ({'text': 'BATTERY'}, [200.0]),
    ({'run_id': 'r1'}, [400.0]),
])
def test_query_filters(db, args, ats):
    log = filled(db)
    assert [e['at'] for e in log.query(**args)['entries']] == ats
    log.stop()


def test_query_pages_older_and_newer(db):
    log = filled(db)
    first = log.query(limit=2)
    assert [e['at'] for e in first['entries']] == [400.0, 300.0]
    older = log.query(limit=2, before=first['next'])
    assert [e['at'] for e in older['entries']] == [200.0, 100.0]
    assert older['next'] is None
    log.add('go2_01', 'info', 'navigation', 'later', at=500.0)
    log.flush()
    newer = log.query(after=first['entries'][0]['cursor'])
    assert [e['at'] for e in newer['entries']] == [500.0]
    log.stop()


def test_retention_is_a_ttl_index(db):
    log = EventLog(db['logs'], db['settings'])
    log.start()
    assert log.retention_days() == DEFAULT_RETENTION_DAYS
    log.set_retention(7)
    assert log.retention_days() == 7
    ttl = next(i for i in db['logs'].list_indexes() if 'expireAfterSeconds' in i)
    assert ttl['expireAfterSeconds'] == 7 * 86400
    # Kept across restarts
    again = EventLog(db['logs'], db['settings'])
    again.start()
    assert again.retention_days() == 7
    log.stop()
    again.stop()


def test_bad_retention_refused(db):
    log = EventLog(db['logs'], db['settings'])
    with pytest.raises(ValueError):
        log.set_retention(0)


def test_add_never_raises_without_mongo():
    log = EventLog(None)
    log.add('go2_01', 'info', 'navigation', 'x')
    log.flush()


# -- status changes ----------------------------------------------------------------------

def status(**over):
    s = {'navigation_state': 'idle', 'localization_status': 'localized', 'robot_mode': 'locomotion',
         'is_paused': False, 'walking_enabled': True, 'locomotion_policy': 'htx',
         'current_map_id': 'm1', 'height_scan_lost': False, 'battery_percentage': 80}
    s.update(over)
    return s


def watcher():
    rec = Recorder()
    return StatusWatcher(rec, map_label=lambda m: {'m1': 'lab', 'm2': 'hall'}.get(m, m)), rec


def test_first_status_is_only_a_baseline():
    w, rec = watcher()
    w.on_status('go2_01', status(), 1.0)
    assert rec.entries == []


@pytest.mark.parametrize('change, kind, severity', [
    ({'navigation_state': 'navigating'}, 'navigation', 'info'),
    ({'navigation_state': 'error'}, 'navigation', 'error'),
    ({'navigation_state': 'navigation_failed'}, 'navigation', 'warning'),
    ({'navigation_state': 'unlocalized'}, 'navigation', 'warning'),
    ({'navigation_state': 'waiting'}, 'navigation', 'info'),
    ({'navigation_state': 'station'}, 'navigation', 'info'),
    ({'navigation_state': 'charging'}, 'navigation', 'info'),
    ({'localization_status': 'localization_lost'}, 'localization', 'warning'),
    ({'localization_status': 'failed'}, 'localization', 'error'),
    ({'is_paused': True}, 'navigation', 'info'),
    ({'robot_mode': 'damping'}, 'robot', 'info'),
    ({'walking_enabled': False}, 'robot', 'info'),
    ({'locomotion_policy': 'unitree'}, 'robot', 'info'),
    ({'current_map_id': 'm2'}, 'localization', 'info'),
    ({'height_scan_lost': True}, 'robot', 'warning'),
])
def test_each_change_logged_once(change, kind, severity):
    w, rec = watcher()
    w.on_status('go2_01', status(), 1.0)
    w.on_status('go2_01', status(**change), 2.0)
    w.on_status('go2_01', status(**change), 3.0)
    assert rec.kinds() == [(kind, severity)]


def test_paused_state_is_not_logged_twice():
    w, rec = watcher()
    w.on_status('go2_01', status(navigation_state='navigating'), 1.0)
    w.on_status('go2_01', status(navigation_state='paused', is_paused=True), 2.0)
    assert rec.messages() == ['Paused']


def test_map_named_in_messages():
    w, rec = watcher()
    w.on_status('go2_01', status(), 1.0)
    w.on_status('go2_01', status(current_map_id='m2', localization_status='localization_lost'), 2.0)
    assert any('hall' in m for m in rec.messages())


def test_battery_crossings_with_rearm():
    w, rec = watcher()
    for pct in (80, 41, 40, 39, 30, 20, 19, 25, 21, 50, 40):
        w.on_status('go2_01', status(battery_percentage=pct), 1.0)
    assert rec.kinds() == [('battery', 'warning'), ('battery', 'error'), ('battery', 'warning')]


def test_online_offline_and_maps_from_ticks():
    w, rec = watcher()
    view = {'robot_id': 'go2_01', 'online': False, 'maps_ok': None}
    w.tick([view], 1.0)          # baseline: no entry
    w.tick([{**view, 'online': True, 'maps_ok': True}], 10.0)
    w.tick([{**view, 'online': True, 'maps_ok': False}], 11.0)
    w.tick([{**view, 'online': False, 'maps_ok': False}], 12.0)
    assert rec.kinds() == [('connection', 'info'), ('maps', 'warning'), ('connection', 'warning')]


def test_online_right_after_startup_is_not_logged():
    # c2_fleet restarted: its first tick beats the robot's first status
    w, rec = watcher()
    view = {'robot_id': 'go2_01', 'online': False, 'maps_ok': None}
    w.tick([view], 1.0)
    w.tick([{**view, 'online': True}], 2.0)
    w.tick([{**view, 'online': False}], 10.0)
    assert rec.kinds() == [('connection', 'warning')]


def test_a_robot_coming_back_starts_a_new_baseline():
    w, rec = watcher()
    w.on_status('go2_01', status(), 1.0)
    w.tick([{'robot_id': 'go2_01', 'online': True, 'maps_ok': None}], 1.0)
    w.tick([{'robot_id': 'go2_01', 'online': False, 'maps_ok': None}], 2.0)
    w.on_status('go2_01', status(navigation_state='navigating'), 3.0)
    assert [k for k, _ in rec.kinds()] == ['connection']


def test_link_dropped_is_a_warning():
    w, rec = watcher()
    w.on_connection('go2_01', 'online')
    w.on_connection('go2_01', 'offline')
    w.on_connection('go2_01', 'online')
    assert rec.kinds() == [('connection', 'warning'), ('connection', 'info')]


def test_link_state_replayed_at_startup_is_not_logged():
    w, rec = watcher()
    w.on_connection('go2_01', 'offline')
    w.on_connection('go2_01', 'offline')
    assert rec.entries == []


def test_refused_handshake_logged_once_per_caller():
    w, rec = watcher()
    for now in (1.0, 2.0, 3.0):
        w.refused('go2_01', '10.0.0.9', 'not registered in C2', now)
    w.refused('go2_01', '10.0.0.9', 'not registered in C2', 1000.0)
    assert len(rec.entries) == 2 and rec.entries[0]['severity'] == 'warning'


# -- registry listeners ---------------------------------------------------------------------

def test_registry_calls_every_listener():
    r = RobotRegistry()
    register(r)
    seen = []
    r.set_listeners(status=lambda *a: seen.append('a'))
    r.add_listeners(status=lambda *a: seen.append('b'), connection=lambda *a: seen.append('c'))
    r.on_status('go2_01', {}, 1.0)
    r.on_connection('go2_01', 'online')
    assert seen == ['a', 'b', 'c']


@pytest.mark.parametrize('state, text', [
    ('waiting', 'Waiting for its path'),
    ('station', 'At a station (C2 leaves it until released)'),
    ('charging', 'Charging'),
])
def test_nav_text_new_states(state, text):
    w, rec = watcher()
    w.on_status('go2_01', status(), 1.0)
    w.on_status('go2_01', status(navigation_state=state), 2.0)
    assert rec.messages() == [text]
