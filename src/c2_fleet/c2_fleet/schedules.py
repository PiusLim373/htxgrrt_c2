"""Schedules: C2 creates a mission from a workflow at set times.

`when`: {repeat, days, from, until, time, every_min, to_time}
  repeat     once | daily | weekly (days 0 = Monday .. 6) | monthly (days 1..31)
  from       first date 'YYYY-MM-DD' (once: the date); until: last date, or None
  time       'HH:MM'; with every_min, again every so many minutes up to to_time
Times are wall-clock times in C2's timezone.
"""

import asyncio
import logging
import re
import time
import uuid
from datetime import date, datetime, timedelta

from c2_fleet.missions import MissionRefused, label_of

log = logging.getLogger('c2_fleet.schedules')

REPEATS = ('once', 'daily', 'weekly', 'monthly')
# A start missed by more than this is skipped (C2 was off)
LATE_SEC = 300.0
MAX_OCCURRENCES = 2000
MIN_EVERY = 5
TIME_RE = re.compile(r'^([01]\d|2[0-3]):[0-5]\d$')
VIEW_KEYS = ('name', 'workflow_id', 'pins', 'robot_id', 'priority', 'enabled', 'when', 'skip',
             'last')


class BadSchedule(ValueError):
    """The message says what is wrong."""


def _minutes(hhmm):
    return int(hhmm[:2]) * 60 + int(hhmm[3:])


def _date(value, what):
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError) as exc:
        raise BadSchedule(f'Choose {what}.') from exc


def clean_when(w):
    """A checked copy; BadSchedule."""
    if w.get('repeat') not in REPEATS:
        raise BadSchedule('Choose how often it repeats.')
    first = _date(w.get('from'), 'a date' if w['repeat'] == 'once' else 'a first date')
    last = None
    if w['repeat'] != 'once' and w.get('until'):
        last = _date(w['until'], 'a last date')
        if last < first:
            raise BadSchedule('The last date is before the first.')
    if not TIME_RE.match(str(w.get('time') or '')):
        raise BadSchedule('Choose a time.')
    days = sorted(set(w.get('days') or []))
    low, high = (0, 6) if w['repeat'] == 'weekly' else (1, 31)
    if w['repeat'] in ('weekly', 'monthly'):
        if not days:
            raise BadSchedule('Choose at least one day.')
        if any(not isinstance(d, int) or not low <= d <= high for d in days):
            raise BadSchedule('Bad days.')
    else:
        days = []
    every, to_time = w.get('every_min'), None
    if every is not None:
        to_time = str(w.get('to_time') or '')
        if not isinstance(every, int) or not MIN_EVERY <= every <= 1440:
            raise BadSchedule(f'Repeat every {MIN_EVERY} to 1440 minutes.')
        if not TIME_RE.match(to_time) or _minutes(to_time) <= _minutes(w['time']):
            raise BadSchedule('The end time must be after the start time.')
    return {'repeat': w['repeat'], 'days': days, 'from': first.isoformat(),
            'until': last.isoformat() if last else None, 'time': w['time'],
            'every_min': every, 'to_time': to_time}


def _on_day(when, d):
    if d < date.fromisoformat(when['from']):
        return False
    if when['until'] and d > date.fromisoformat(when['until']):
        return False
    return {'once': d.isoformat() == when['from'], 'daily': True,
            'weekly': d.weekday() in when['days'], 'monthly': d.day in when['days']}[when['repeat']]


def occurrences(when, start, end, tz):
    """Epoch seconds t with start <= t < end, in order (at most MAX_OCCURRENCES)."""
    out = []
    d = max(datetime.fromtimestamp(start, tz).date(), date.fromisoformat(when['from']))
    last = datetime.fromtimestamp(end, tz).date()
    if when['until']:
        last = min(last, date.fromisoformat(when['until']))
    if when['repeat'] == 'once':
        last = min(last, date.fromisoformat(when['from']))
    first_min = _minutes(when['time'])
    step = when['every_min']
    minutes = range(first_min, _minutes(when['to_time']) + 1, step) if step else (first_min,)
    while d <= last and len(out) < MAX_OCCURRENCES:
        if _on_day(when, d):
            for m in minutes:
                t = datetime(d.year, d.month, d.day, m // 60, m % 60, tzinfo=tz).timestamp()
                if start <= t < end:
                    out.append(t)
        d += timedelta(days=1)
    return out


class Scheduler:

    def __init__(self, engine, tz, collection=None, clock=time.time, event_log=None):
        self._engine = engine
        self._tz = tz
        self._col = collection
        self._clock = clock
        self.event_log = event_log
        self._all = {}
        self._checked = None   # everything up to here has been started or skipped

    def load(self):
        self._checked = self._clock()
        if self._col is None:
            return
        for doc in self._col.find():
            s = {k: v for k, v in doc.items() if k != '_id'}
            self._all[doc['_id']] = s
        state = self._col.database['settings'].find_one({'_id': 'schedules'}) or {}
        # Starts missed while C2 was off are looked at once more, so they are logged as skipped
        self._checked = max(state.get('checked', self._checked), self._checked - 86400)

    # -- editing -------------------------------------------------------------------------

    def list(self):
        return [self._view(sid) for sid in self._all]

    def _view(self, sid):
        s = self._all[sid]
        now = self._clock()
        upcoming = next((t for t in occurrences(s['when'], now, now + 400 * 86400, self._tz)
                         if t not in s['skip']), None) if s['enabled'] else None
        return {'id': sid, 'next': upcoming, **{k: s[k] for k in VIEW_KEYS}}

    def save(self, sid, body):
        """Create (sid None) or change a schedule."""
        name = str(body.get('name') or '').strip()[:80]
        if not name:
            raise BadSchedule('Give it a name.')
        if sid is not None and sid not in self._all:
            raise LookupError('unknown schedule')
        when = clean_when(body['when'])
        old = self._all.get(sid) or {'skip': [], 'last': None}
        s = {'name': name, 'workflow_id': body['workflow_id'], 'pins': dict(body.get('pins') or {}),
             'robot_id': body.get('robot_id'), 'priority': body['priority'],
             'enabled': bool(body.get('enabled', True)), 'when': when,
             'skip': old['skip'] if old.get('when') == when else [], 'last': old['last']}
        sid = sid or f's_{uuid.uuid4().hex}'
        self._all[sid] = s
        self._store(sid)
        return self._view(sid)

    def remove(self, sid):
        if self._all.pop(sid, None) is None:
            raise LookupError('unknown schedule')
        if self._col is not None:
            self._col.delete_one({'_id': sid})

    def skip(self, sid, at, on=True):
        """Leave out one start time (on), or put it back."""
        s = self._all.get(sid)
        if s is None:
            raise LookupError('unknown schedule')
        if at not in occurrences(s['when'], at, at + 1, self._tz):
            raise BadSchedule('That is not a start time of this schedule.')
        keep = [t for t in s['skip'] if t != at and t > self._clock() - 86400]
        s['skip'] = sorted([*keep, at]) if on else keep
        self._store(sid)
        return self._view(sid)

    def _store(self, sid):
        if self._col is not None:
            self._col.replace_one({'_id': sid}, {**self._all[sid], '_id': sid}, upsert=True)

    def calendar(self, start, end):
        """Upcoming starts in [start, end): [{schedule_id, at, skipped}]. Past ones are missions."""
        now = self._clock()
        return sorted(({'schedule_id': sid, 'at': t, 'skipped': t in s['skip']}
                       for sid, s in self._all.items() if s['enabled']
                       for t in occurrences(s['when'], max(start, now), end, self._tz)),
                      key=lambda o: o['at'])

    # -- starting --------------------------------------------------------------------------

    async def run(self, period=1.0):
        while True:
            try:
                self.tick()
            except Exception:  # noqa: BLE001  a bad tick must not stop the next
                log.exception('schedule tick failed')
            await asyncio.sleep(period)

    def tick(self):
        now = self._clock()
        if self._checked is None or now <= self._checked:
            return
        since, self._checked = self._checked, now
        due = False
        for sid, s in list(self._all.items()):
            if not s['enabled']:
                continue
            times = occurrences(s['when'], since, now, self._tz)
            if not times:
                continue
            due = True
            for t in times[:-1]:
                if t not in s['skip'] and now - t > LATE_SEC:
                    self._result(sid, t, None, 'C2 was off at the time')
            self._start(sid, s, times[-1], now)
        if self._col is not None and (due or int(now) // 60 != int(since) // 60):
            self._col.database['settings'].update_one(
                {'_id': 'schedules'}, {'$set': {'checked': now}}, upsert=True)

    def _start(self, sid, s, at, now):
        if at in s['skip']:
            self._result(sid, at, None, 'left out in the calendar', severity='info')
            return
        if now - at > LATE_SEC:
            self._result(sid, at, None, 'C2 was off at the time')
            return
        going = self._engine.going_for(sid)
        if going is not None:
            self._result(sid, at, None, f'{label_of(going)} from last time is still going')
            return
        try:
            m = self._engine.create(s['workflow_id'], s['pins'], s['robot_id'], s['priority'],
                                    schedule_id=sid)
        except MissionRefused as exc:
            self._result(sid, at, None, str(exc))
            return
        self._result(sid, at, m, '')

    def _result(self, sid, at, mission, why, severity='warning'):
        s = self._all[sid]
        s['last'] = {'at': at, 'mission_id': mission['mission_id'] if mission else None,
                     'why': why}
        self._store(sid)
        if self.event_log is None:
            return
        when = datetime.fromtimestamp(at, self._tz).strftime('%d %b %H:%M')
        text = f'started {mission["name"]} #{mission["no"]}' if mission else f'not started: {why}'
        self.event_log.add(None, 'info' if mission else severity, 'mission',
                           f'Schedule {s["name"]}, {when}: {text}', source='c2', at=self._clock(),
                           mission_id=mission['mission_id'] if mission else None)
