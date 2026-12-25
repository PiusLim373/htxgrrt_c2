"""A robot and a C2 link for the executor tests: everything answers at once unless told not to."""

from concurrent.futures import Future
import itertools
from pathlib import Path

from mission_core.clock import Clock
from mission_core.executor import MissionExecutor
from mission_core.store import Store

_ids = itertools.count(1)


def done(*result):
    f = Future()
    f.set_result(result if len(result) > 1 else result[0])
    return f


class FakeRobot:

    def __init__(self):
        self.calls = []
        self.fail = {}          # call name -> message
        self.navplan = {'navplan_id': 0, 'status': '', 'paused': False}
        self.at = {'map': 'm1', 'x': 1.0, 'y': 2.0}
        self.watching = False
        self.stops = True       # stop() really stops
        self.pending = None     # a list: photo futures are put here, unanswered

    def _do(self, name, *args):
        self.calls.append((name, *args))
        return (False, self.fail[name]) if name in self.fail else (True, 'ok')

    def names(self, *only):
        return [c[0] for c in self.calls if not only or c[0] in only]

    def pose(self):
        return self.at

    def nav(self):
        return dict(self.navplan)

    def va_on(self):
        return self.watching

    def photos(self, folder):
        ok, msg = self._do('photos', str(folder))
        if self.pending is not None:
            f = Future()
            self.pending.append(f)
            return f
        if ok:
            Path(folder).mkdir(parents=True, exist_ok=True)
            (Path(folder) / 'front.jpg').write_bytes(b'jpeg')
        return done(ok, msg, 1 if ok else 0)

    def va(self, on, detect):
        ok, msg = self._do('va', on, tuple(detect))
        if ok:
            self.watching = on
        return done(ok, msg)

    def sound(self, on, clip, play):
        return done(*self._do('sound', on, clip, play))

    def stop(self):
        ok, msg = self._do('stop')
        if ok and self.stops:
            self.navplan['status'] = 'cancelled'
        return done(ok, msg)

    def pause(self, on):
        ok, msg = self._do('pause', on)
        if ok:
            self.navplan['paused'] = on
        return done(ok, msg)


class FakeLink:

    def __init__(self):
        self.up = True
        self.reports = []
        self.uploads = []
        self.confirm = None     # the executor, when C2 confirms every report
        self.answer = 'saved'

    def online(self):
        return self.up

    def report(self, data):
        self.reports.append(data)
        if self.confirm is not None:
            self.confirm.ack(data['mission_id'], data['seq'])

    def upload(self, mission_id, key, folder, at, pose):
        self.uploads.append(key)
        return done(self.answer)


class Rig:

    def __init__(self, root, skills=('va', 'sound')):
        self.root = root
        self.skills = skills
        self.t = 1000.0
        self.wrong = 0.0        # the robot's wall clock is this much off
        self.power = 1          # goes up with every power cycle
        self.robot = FakeRobot()
        self.link = FakeLink()
        self.boot()

    def boot(self):
        """Start the executor, as a fresh process would."""
        self.ex = MissionExecutor(
            self.robot, self.link, Store(self.root), self.skills,
            clock=Clock(lambda: self.t + self.wrong, lambda: self.t, f'boot{self.power}'))

    def run(self, sec=2.0):
        for _ in range(round(sec / 0.2)):
            self.t += 0.2
            self.ex.tick()

    def op(self, op, **args):
        """Send a command and run until it is answered."""
        fut = self.ex.command(op, {'mission_id': 'm_1', **args})
        for _ in range(100):
            if fut.done():
                return fut.result()
            self.run(0.2)
        raise AssertionError(f'{op} not answered')

    def start(self, *blocks, mission_id='m_1'):
        return self.op('start', mission_id=mission_id, label='Patrol #1', blocks=list(blocks))

    def begin(self, *blocks):
        assert self.start(*blocks)[0]
        self.run(1)

    @property
    def m(self):
        return self.ex.view()

    @property
    def visit(self):
        return self.m['want']['visit']

    def leg(self, navplan_id, last=True, visit=None, drive=True):
        """C2's route part, as robot_agent hands it over; then the robot drives it."""
        out = self.op('leg', navplan_id=navplan_id, last=last,
                      visit=self.visit if visit is None else visit)
        if out[0] and drive:
            self.robot.navplan.update(navplan_id=navplan_id, status='executing')
        return out

    def arrive(self):
        self.robot.navplan['status'] = 'completed'
        self.run(1)

    def said(self):
        """Every event ever reported, once."""
        seen = {}
        for r in self.link.reports:
            for e in r['events']:
                seen[(r['mission_id'], e['n'])] = e['text']
        return ' | '.join(seen.values())


def b(btype, lane=None, **p):
    out = {'id': f'b_{next(_ids)}', 'type': btype, 'p': p}
    return out if lane is None else {**out, 'blocks': list(lane)}


def goto(on_fail='intervene'):
    return b('goto', pin='P1', pin_name='P1', mode='through', on_fail=on_fail)


def wait(sec=1):
    return b('wait', sec=sec)


def photos(on_fail='skip'):
    return b('photos', on_fail=on_fail)


def va(on=True, then='intervene', lane=()):
    return b('va', lane, on=on, detect=['intrusion'], next=then)


def sound(clip='siren', play='loop', on=True):
    return b('sound', on=on, clip=clip, play=play)
