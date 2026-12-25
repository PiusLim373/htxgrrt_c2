"""Robots go back to a charger once their mission is complete or cancelled.

The operator always wins: a cancelled return, or any goal sent by hand, and the robot is left
alone until its next mission ends. A mission may take a returning robot too (missions.py).
"""

import logging
import time

from c2_fleet.runs import AT_CHARGER, BUSY_NAV, NO_CHARGERS, RETURN, RunRefused
from c2_fleet.runs import FINAL as RUN_FINAL

log = logging.getLogger('c2_fleet.returns')

SETTINGS_ID = 'auto_return'
# Time for a waiting mission to take the robot first
FIRST_SEC = 3.0
RETRY_SEC = 10.0
TRIES = 3
# Driving a route C2 did not send for this long: somebody else wants the robot
FOREIGN_SEC = 5.0


class AutoReturn:

    def __init__(self, executor, robot, mission_of, spawn, settings=None, clock=time.time,
                 event_log=lambda: None, ending=lambda _robot_id: None):
        """robot(id): its registry view; spawn(coro) runs a task on the loop; ending(id): a
        mission the robot has yet to stop."""
        self._ex = executor
        self._robot = robot
        self._mission_of = mission_of
        self._spawn = spawn
        self._ending = ending
        self._col = settings
        self._clock = clock
        self._event_log = event_log
        self.enabled = True
        self._due = {}   # robot_id -> {label, run_id, why, tries, at, busy, foreign}
        executor.on_operator = self.drop

    def load(self):
        if self._col is None:
            return
        doc = self._col.find_one({'_id': SETTINGS_ID}) or {}
        self.enabled = bool(doc.get('enabled', True))
        for d in doc.get('due') or []:
            self._due[d['robot_id']] = self._entry(d['label'], d.get('run_id'))

    def set_enabled(self, on):
        """Off: no new returns; one under way carries on."""
        self.enabled = bool(on)
        if not on:
            self._due.clear()
        self._save()

    def arm(self, robot_id, label):
        """Its mission is over; label: which one and how, for the log."""
        if self.enabled:
            self._due[robot_id] = self._entry(label)
            self._save()

    def drop(self, robot_id):
        """Somebody else decides where this robot goes."""
        if self._due.pop(robot_id, None) is not None:
            self._save()

    def view(self, robot_id):
        """{why} of a robot that still has to return: '' or what it waits for. None: nothing due."""
        e = self._due.get(robot_id)
        return {'why': e['why']} if e else None

    def tick(self):
        for robot_id, e in list(self._due.items()):
            if not e['busy']:
                self._step(robot_id, e)

    def _entry(self, label, run_id=None):
        return {'label': label, 'run_id': run_id, 'why': '', 'tries': 0,
                'at': self._clock() + FIRST_SEC, 'busy': False, 'foreign': None}

    def _step(self, robot_id, e):
        now = self._clock()
        if self._mission_of(robot_id):
            self.drop(robot_id)
            return
        if self._ending(robot_id):
            return               # it may still be driving for it
        if e['run_id']:
            run = self._ex.get_run(e['run_id'])
            if run is not None and run['state'] not in RUN_FINAL:
                return
            e['run_id'] = None
            if run is not None and run['state'] in ('completed', 'cancelled'):
                self.drop(robot_id)
                return
            e['tries'] += 1
            message = run['message'] if run else 'the route is gone'
            if e['tries'] >= TRIES:
                self._log(robot_id, f'Not returning to a charger after {TRIES} tries: {message}',
                          'warning')
                self.drop(robot_id)
                return
            e['at'] = now + RETRY_SEC
            self._save()
        if self._ex.is_active(robot_id):
            return               # the mission's last route closing, or making way for a robot
        nav = ((self._robot(robot_id) or {}).get('status') or {}).get('navigation_state')
        if nav == 'charging':
            self.drop(robot_id)
            return
        if nav in BUSY_NAV:
            e['foreign'] = now if e['foreign'] is None else e['foreign']
            if now - e['foreign'] > FOREIGN_SEC:
                self.drop(robot_id)
            return
        e['foreign'] = None
        if now >= e['at'] and not self._ex.settling(robot_id):
            e['busy'] = True
            self._spawn(self._go(robot_id, e))

    async def _go(self, robot_id, e):
        try:
            run = await self._ex.charge(
                robot_id, origin=RETURN, priority=0,
                wanted=lambda: self._due.get(robot_id) is e and not self._mission_of(robot_id))
            e.update(run_id=run['run_id'], why='')
            if run['state'] not in RUN_FINAL:
                self._log(robot_id, f'{e["label"]}: returning to '
                                    f'{run["target"]["name"]}')
            self._save()
        except RunRefused as exc:
            why = str(exc)
            if self._due.get(robot_id) is not e:
                return
            if why.startswith(AT_CHARGER) or why == NO_CHARGERS:
                self.drop(robot_id)
                return
            if why != e['why']:
                e['why'] = why
                self._log(robot_id, f'Waiting to return to a charger: {why}')
            e['at'] = self._clock() + RETRY_SEC
        finally:
            e['busy'] = False

    def _log(self, robot_id, text, severity='info'):
        events = self._event_log()
        if events is not None:
            events.add(robot_id, severity, 'route', text, source='c2', at=self._clock())

    def _save(self):
        if self._col is None:
            return
        due = [{'robot_id': r, 'label': e['label'], 'run_id': e['run_id']}
               for r, e in self._due.items()]
        try:
            self._col.update_one({'_id': SETTINGS_ID},
                                 {'$set': {'enabled': self.enabled, 'due': due}}, upsert=True)
        except Exception as exc:  # noqa: BLE001  returns go on without Mongo
            log.warning('auto-return not saved: %s', exc)
