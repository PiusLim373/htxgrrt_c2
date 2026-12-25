"""C2's event log: what happened to each robot, in Mongo `logs`, read by the Logs page.

EventLog writes entries on its own thread (callers are the MQTT thread and the event loop) and
answers filtered, paged queries. Entries expire through a TTL index after the retention set in
Settings (settings {_id: 'logs', retention_days}).

StatusWatcher turns the robots' status stream into entries: only changes are logged, never
the 5 Hz status itself.
"""

import logging
import queue
import re
import threading
import time
from datetime import datetime, timezone

from bson import ObjectId
from bson.errors import InvalidId
from pymongo import ASCENDING, DESCENDING

log = logging.getLogger('c2_fleet.event_log')

SEVERITIES = ('info', 'warning', 'error')
KINDS = ('connection', 'fleet', 'navigation', 'localization', 'robot', 'battery', 'maps',
         'route', 'command', 'photos', 'mission')
DEFAULT_RETENTION_DAYS = 90
MAX_RETENTION_DAYS = 3650
SETTINGS_ID = 'logs'
TTL_INDEX = 'ttl_at_dt'
MAX_LIMIT = 500


def make_cursor(doc):
    return f'{doc["at"]!r}|{doc["_id"]}'


def parse_cursor(cursor):
    """(at, ObjectId) or ValueError."""
    try:
        at, oid = str(cursor).split('|', 1)
        return float(at), ObjectId(oid)
    except (ValueError, InvalidId) as exc:
        raise ValueError(f'bad cursor {cursor!r}') from exc


def entry_view(doc):
    return {'id': str(doc['_id']), 'cursor': make_cursor(doc), 'at': doc['at'],
            'robot_id': doc.get('robot_id'), 'severity': doc.get('severity'),
            'kind': doc.get('kind'), 'message': doc.get('message', ''),
            'source': doc.get('source', 'robot'), 'run_id': doc.get('run_id'),
            'mission_id': doc.get('mission_id'),
            'data': doc.get('data')}


class EventLog:

    def __init__(self, collection=None, settings=None, clock=time.time):
        self._col = collection
        self._settings = settings
        self._clock = clock
        self._queue = queue.Queue()
        self._thread = None
        self._retention = DEFAULT_RETENTION_DAYS

    # -- lifecycle -------------------------------------------------------------

    def start(self):
        """Read the retention, make the indexes, start the writer."""
        if self._col is None:
            return
        if self._settings is not None:
            doc = self._settings.find_one({'_id': SETTINGS_ID}) or {}
            days = doc.get('retention_days')
            if isinstance(days, int) and 1 <= days <= MAX_RETENTION_DAYS:
                self._retention = days
        self._col.create_index([('at', DESCENDING), ('_id', DESCENDING)])
        self._col.create_index([('robot_id', ASCENDING), ('at', DESCENDING)])
        self._ensure_ttl()
        self._thread = threading.Thread(target=self._write_loop, name='event_log', daemon=True)
        self._thread.start()

    def stop(self):
        if self._thread is not None:
            self._queue.put(None)
            self._thread.join(timeout=5)
            self._thread = None

    def flush(self):
        """Wait until every entry added so far is written (tests)."""
        if self._thread is not None:
            self._queue.join()

    # -- writing ---------------------------------------------------------------

    def add(self, robot_id, severity, kind, message, source='robot', run_id=None, data=None,
            at=None, mission_id=None):
        """Never raises: a log that cannot be written must not break what it logs."""
        at = self._clock() if at is None else at
        doc = {'at': at, 'at_dt': datetime.fromtimestamp(at, tz=timezone.utc),
               'robot_id': robot_id, 'severity': severity if severity in SEVERITIES else 'info',
               'kind': kind, 'message': message, 'source': source}
        if run_id:
            doc['run_id'] = run_id
        if mission_id:
            doc['mission_id'] = mission_id
        if data:
            doc['data'] = data
        log.debug('%s %s %s: %s', robot_id, severity, kind, message)
        if self._col is None:
            return
        if self._thread is not None:
            self._queue.put(doc)
        else:
            self._insert(doc)

    def _write_loop(self):
        while True:
            doc = self._queue.get()
            try:
                if doc is None:
                    return
                self._insert(doc)
            finally:
                self._queue.task_done()

    def _insert(self, doc):
        try:
            self._col.insert_one(doc)
        except Exception as exc:  # noqa: BLE001  Mongo down: the entry is lost, C2 goes on
            log.warning('log entry not saved: %s', exc)

    # -- retention ---------------------------------------------------------------

    def retention_days(self):
        return self._retention

    def set_retention(self, days):
        if not isinstance(days, int) or not 1 <= days <= MAX_RETENTION_DAYS:
            raise ValueError(f'retention must be 1 to {MAX_RETENTION_DAYS} days')
        self._retention = days
        if self._settings is not None:
            self._settings.update_one({'_id': SETTINGS_ID}, {'$set': {'retention_days': days}},
                                      upsert=True)
        if self._col is not None:
            self._ensure_ttl()

    def _ensure_ttl(self):
        seconds = self._retention * 86400
        current = next((i for i in self._col.list_indexes() if i['name'] == TTL_INDEX), None)
        if current is None:
            self._col.create_index('at_dt', name=TTL_INDEX, expireAfterSeconds=seconds)
        elif current.get('expireAfterSeconds') != seconds:
            self._col.database.command('collMod', self._col.name,
                                       index={'name': TTL_INDEX, 'expireAfterSeconds': seconds})

    # -- reading -------------------------------------------------------------------

    def query(self, robots=None, since=None, until=None, severities=None, kinds=None,
              text=None, run_id=None, mission_id=None, before=None, after=None, limit=200):
        """{entries (newest first), next}: next is the cursor for older entries, or None.

        before: entries older than that cursor. after: entries newer than it (live updates).
        ValueError on a bad cursor.
        """
        limit = max(1, min(int(limit), MAX_LIMIT))
        if self._col is None:
            return {'entries': [], 'next': None}
        q = {}
        if robots:
            q['robot_id'] = {'$in': list(robots)}
        if severities:
            q['severity'] = {'$in': list(severities)}
        if kinds:
            q['kind'] = {'$in': list(kinds)}
        if run_id:
            q['run_id'] = run_id
        if mission_id:
            q['mission_id'] = mission_id
        if text:
            q['message'] = {'$regex': re.escape(text), '$options': 'i'}
        at = {}
        if since is not None:
            at['$gte'] = since
        if until is not None:
            at['$lte'] = until
        if at:
            q['at'] = at
        ands = [q]
        if before:
            b_at, b_id = parse_cursor(before)
            ands.append({'$or': [{'at': {'$lt': b_at}}, {'at': b_at, '_id': {'$lt': b_id}}]})
        if after:
            a_at, a_id = parse_cursor(after)
            ands.append({'$or': [{'at': {'$gt': a_at}}, {'at': a_at, '_id': {'$gt': a_id}}]})
        flt = {'$and': ands} if len(ands) > 1 else q
        if after:
            docs = list(self._col.find(flt).sort([('at', ASCENDING), ('_id', ASCENDING)])
                        .limit(limit))
            return {'entries': [entry_view(d) for d in reversed(docs)], 'next': None}
        docs = list(self._col.find(flt).sort([('at', DESCENDING), ('_id', DESCENDING)])
                    .limit(limit + 1))
        more = len(docs) > limit
        docs = docs[:limit]
        return {'entries': [entry_view(d) for d in docs],
                'next': make_cursor(docs[-1]) if more else None}


# -- status changes --------------------------------------------------------------------------

NAV_TEXT = {
    'initializing': 'Starting up', 'idle': 'Idle', 'navigating': 'Navigating',
    'error': 'Navigation error', 'unlocalized': 'Not localized', 'canceled': 'Route cancelled',
    'paused': 'Paused', 'navigation_failed': 'Could not reach the goal',
    'map_switching': 'Switching map', 'waiting': 'Waiting for its path',
    'station': 'At a station (C2 leaves it until released)', 'charging': 'Charging',
}
NAV_SEVERITY = {'error': 'error', 'navigation_failed': 'warning', 'unlocalized': 'warning'}
LOC = {
    'localized': ('info', 'Localized on {map}'),
    'localization_lost': ('warning', 'Lost its position on {map}'),
    'failed': ('error', 'Localization failed on {map}'),
    'pending': ('info', 'Localizing on {map}'),
    'not_started': ('info', 'Localization not started'),
}
BATTERY_LEVELS = ((20, 'error'), (40, 'warning'))
BATTERY_REARM = 5
REFUSED_REPEAT_SEC = 600.0
FIELDS = ('navigation_state', 'localization_status', 'robot_mode', 'is_paused',
          'walking_enabled', 'locomotion_policy', 'current_map_id', 'height_scan_lost')


def words(value):
    return str(value or 'unknown').replace('_', ' ')


class StatusWatcher:
    """Robot status, connection and handshakes into log entries (any thread)."""

    def __init__(self, event_log, map_label=None, stale_sec=3.0):
        self._log = event_log
        self._label = map_label or (lambda m: m)
        self._stale = stale_sec
        self._lock = threading.Lock()
        self._last = {}       # robot_id -> FIELDS values
        self._before_pause = {}
        self._armed = {}      # robot_id -> {level: bool}
        self._online = {}
        self._maps_ok = {}
        self._since = {}      # robot_id -> first tick that saw it
        self._link = {}       # robot_id -> last MQTT link state
        self._refused = {}    # (robot_id, ip, reason) -> when last logged

    def _map(self, map_id):
        if not map_id:
            return 'no map'
        try:
            return self._label(map_id)
        except Exception:  # noqa: BLE001  graph store down: the id still says which map
            return map_id

    def on_status(self, robot_id, status, now=None):
        if not isinstance(status, dict):
            return
        with self._lock:
            out = self._battery(robot_id, status.get('battery_percentage'))
            cur = {k: status.get(k) for k in FIELDS}
            prev = self._last.get(robot_id)
            self._last[robot_id] = cur
            if prev is not None:
                out += self._changes(robot_id, prev, cur)
        for severity, kind, message in out:
            self._log.add(robot_id, severity, kind, message, at=now)

    def _battery(self, robot_id, pct):
        if not isinstance(pct, (int, float)) or isinstance(pct, bool):
            return []
        armed = self._armed.setdefault(robot_id, {level: True for level, _ in BATTERY_LEVELS})
        out = []
        for level, severity in BATTERY_LEVELS:   # lowest first: one entry per drop
            if pct <= level and armed[level]:
                for lv, _ in BATTERY_LEVELS:
                    if lv >= level:
                        armed[lv] = False
                out.append((severity, 'battery', f'Battery low: {round(pct)}%'))
                break
        for level, _ in BATTERY_LEVELS:
            if pct >= level + BATTERY_REARM:
                armed[level] = True
        return out

    def _changes(self, robot_id, prev, cur):
        out = []
        if cur['current_map_id'] != prev['current_map_id'] and cur['current_map_id']:
            out.append(('info', 'localization', f'Map loaded: {self._map(cur["current_map_id"])}'))
        if cur['localization_status'] != prev['localization_status']:
            severity, text = LOC.get(cur['localization_status'],
                                     ('info', f'Localization: {words(cur["localization_status"])}'))
            out.append((severity, 'localization', text.format(map=self._map(cur['current_map_id']))))
        if bool(cur['is_paused']) != bool(prev['is_paused']):
            out.append(('info', 'navigation', 'Paused' if cur['is_paused'] else 'Resumed'))
        old, new = prev['navigation_state'], cur['navigation_state']
        if new != old:
            if new == 'paused':
                self._before_pause[robot_id] = old
            elif not (old == 'paused' and new == self._before_pause.get(robot_id)):
                out.append((NAV_SEVERITY.get(new, 'info'), 'navigation',
                            NAV_TEXT.get(new, f'Navigation: {words(new)}')))
        if cur['robot_mode'] != prev['robot_mode']:
            out.append(('info', 'robot', f'Mode: {words(prev["robot_mode"])} to '
                                         f'{words(cur["robot_mode"])}'))
        if bool(cur['walking_enabled']) != bool(prev['walking_enabled']):
            out.append(('info', 'robot', 'Walking mode on' if cur['walking_enabled']
                        else 'Walking mode off'))
        if cur['locomotion_policy'] != prev['locomotion_policy'] and cur['locomotion_policy']:
            name = {'htx': 'HTX', 'unitree': 'Unitree'}.get(cur['locomotion_policy'],
                                                            cur['locomotion_policy'])
            out.append(('info', 'robot', f'Locomotion: {name}'))
        if bool(cur['height_scan_lost']) != bool(prev['height_scan_lost']):
            out.append(('warning', 'robot', 'Terrain scan lost: walking as if on flat ground')
                       if cur['height_scan_lost'] else ('info', 'robot', 'Terrain scan back'))
        return out

    def on_connection(self, robot_id, state):
        # Changes only: the first state seen is the broker's retained one, replayed at startup.
        with self._lock:
            first = robot_id not in self._link
            same = self._link.get(robot_id) == state
            self._link[robot_id] = state
        if first or same:
            return
        if state == 'offline':
            self._log.add(robot_id, 'warning', 'connection', 'Link to C2 dropped (MQTT)')
        elif state == 'online':
            self._log.add(robot_id, 'info', 'connection', 'Link to C2 up (MQTT)')

    def tick(self, views, now=None):
        """Registry views, every second: online / offline and map sync changes."""
        out = []
        with self._lock:
            seen = set()
            for v in views:
                rid = v['robot_id']
                seen.add(rid)
                online, maps_ok = bool(v.get('online')), v.get('maps_ok')
                if rid not in self._online:
                    self._online[rid], self._maps_ok[rid] = online, maps_ok
                    self._since[rid] = now
                    continue
                if online != self._online[rid]:
                    self._online[rid] = online
                    # Just after startup the first tick beats the first status: not a change.
                    starting = now is not None and self._since[rid] is not None \
                        and now - self._since[rid] < self._stale
                    if online:
                        if not starting:
                            out.append((rid, 'info', 'connection', 'Online'))
                    else:
                        # The next status is a new baseline, not a burst of changes
                        self._last.pop(rid, None)
                        out.append((rid, 'warning', 'connection',
                                    f'Offline: no status for {self._stale:g} s'))
                if maps_ok != self._maps_ok[rid]:
                    if maps_ok is False:
                        out.append((rid, 'warning', 'maps',
                                    "Maps out of date: the robot's maps differ from the active "
                                    'graph'))
                    elif maps_ok is True and self._maps_ok[rid] is False:
                        out.append((rid, 'info', 'maps', 'Maps up to date'))
                    self._maps_ok[rid] = maps_ok
            for rid in [r for r in self._online if r not in seen]:
                for d in (self._online, self._maps_ok, self._since, self._last, self._armed):
                    d.pop(rid, None)
        for rid, severity, kind, message in out:
            self._log.add(rid, severity, kind, message, at=now)

    def refused(self, robot_id, ip, reason, now):
        key = (robot_id, ip, reason)
        with self._lock:
            last = self._refused.get(key)
            if last is not None and now - last < REFUSED_REPEAT_SEC:
                return
            self._refused[key] = now
        self._log.add(robot_id, 'warning', 'connection',
                      f'Handshake refused from {ip}: {reason}', at=now)
