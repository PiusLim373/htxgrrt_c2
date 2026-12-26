"""Mock robot state: what goaway's stack shows C2, stepped by tick(). No I/O."""

from concurrent.futures import Future
from dataclasses import dataclass
import math
import threading

from c2_mock.nav import Follower, Pose2
from c2_mock.navplan import (
    already_there, arrival_pose, check_end_action, check_waypoints, quat_of, segment_count,
    switches_map, target_of)

TICK_HZ = 5
SUBSTEP = 0.05
PENDING_SEC = 1.5
DRAIN_DRIVING = 1.0 / 60
DRAIN_IDLE = 0.2 / 60
CHARGE_RATE = 5.0 / 60
TIME_SCALES = (1, 5)
FLAGS = ('fail_next_switch', 'relocalize_fails', 'stuck', 'battery_drain', 'camera_off')

# localization_manager accepts a relocalize only in these (status) states
RELOCALIZE_STATES = ('unlocalized', 'idle', 'canceled', 'navigation_failed', 'paused', 'error',
                     'map_switching', 'waiting', 'station', 'charging')
WAITING_STATES = ('unlocalized', 'idle', 'canceled', 'navigation_failed', 'waiting', 'charging')
# navplan_processor / goaway_yasmin take a plan only in these
ACCEPTING_STATES = ('idle', 'canceled', 'navigation_failed', 'waiting', 'charging')
# The state a finished route lands in, by its end_action
END_STATES = {'idle': 'idle', 'wait': 'waiting', 'station': 'station', 'charge': 'charging'}
AT_STATION = 'robot is at a station; release it (/station_release) first'


@dataclass
class Config:
    robot_id: str
    cameras: tuple = ('front',)
    skills: tuple = ('va', 'sound')
    vmax: float = 0.5
    wmax: float = 1.0


def done_future(result):
    f = Future()
    f.set_result(result)
    return f


class Robot:

    def __init__(self, cfg):
        self.cfg = cfg
        self._lock = threading.RLock()
        self._flags = {name: False for name in FLAGS}
        self._flags['battery_drain'] = True
        self._time_scale = 1
        self._battery = 100.0
        self.boot()

    # -- boot and link ------------------------------------------------------------------

    def boot(self):
        """Fresh stack: the state goaway shows before the C2 handshake."""
        with self._lock:
            self._nav = 'initializing'
            self._paused = True
            self._walking = True
            self._mode = 'balance_stand'
            self._loc = 'not_started'
            self._map = ''
            self._pose = Pose2(0.0, 0.0, 0.0)
            self._c2 = 'connecting'
            self._maps_hash = ''
            self._map_ids = set()
            self._plan_id = 0
            self._plan_status = ''
            self._wp_index = -1
            self._wp_count = 0
            self._plan = None
            self._end_action = 'idle'
            self._station = False
            self._follower = None
            self._seg_base = 0
            self._seg_stop = 0
            self._job = None
            self._va = []        # what video analytics looks for; empty = off
            self._sound = None   # {clip, play}

    def handshake_ok(self, map_ids, maps_hash):
        with self._lock:
            self._map_ids = set(map_ids)
            self._maps_hash = maps_hash
            self._c2 = 'connected'
            if self._nav == 'initializing':
                self._nav = 'unlocalized'

    # -- settings and flags ---------------------------------------------------------------

    def set_flag(self, name, on):
        if name not in FLAGS:
            raise ValueError(f'unknown flag {name!r}')
        with self._lock:
            self._flags[name] = bool(on)

    def battery_full(self):
        with self._lock:
            self._battery = 100.0

    def battery_set(self, pct):
        with self._lock:
            self._battery = float(max(0, min(100, int(pct))))

    def set_time_scale(self, scale):
        if scale not in TIME_SCALES:
            raise ValueError(f'time scale must be one of {TIME_SCALES}')
        with self._lock:
            self._time_scale = scale

    # -- commands -----------------------------------------------------------------------

    def _shown_state(self):
        return 'paused' if self._paused else self._nav

    def relocalize(self, map_id, x, y, yaw):
        """Future of (ok, message): done at once when refused, else after PENDING_SEC."""
        with self._lock:
            reason = self._relocalize_blocked(map_id)
            if reason:
                return done_future((False, f'Relocalize rejected: {reason}'))
            fut = Future()
            self._map = map_id
            self._pose = Pose2(float(x), float(y), float(yaw))
            self._set_loc('pending')
            self._job = {'kind': 'relocalize', 'left': PENDING_SEC, 'future': fut}
            return fut

    def _relocalize_blocked(self, map_id):
        if self._nav == 'initializing':
            return 'still initializing (waiting for the C2 handshake)'
        shown = self._shown_state()
        if shown not in RELOCALIZE_STATES:
            return f"robot is '{shown}'; allowed: {', '.join(sorted(RELOCALIZE_STATES))}"
        if self._job is not None:
            return 'a localization is already running'
        if map_id not in self._map_ids:
            return f"map '{map_id}' does not exist"
        return None

    def pause(self, paused):
        with self._lock:
            if not paused and not self._walking:
                return False, f"Unpause refused: the robot isn't walking ({self._mode}); WALK first"
            self._paused = bool(paused)
            if paused:
                return True, 'Paused: UI cmd_vel drives, nav cmd_vel ignored'
            return True, 'Unpaused: nav cmd_vel drives, UI cmd_vel ignored'

    def navplan(self, navplan_id, waypoints, end_action):
        with self._lock:
            reason = self._navplan_blocked(waypoints, end_action)
            if reason:
                return False, reason
            self._plan = list(waypoints)
            self._end_action = end_action
            self._plan_id = int(navplan_id)
            self._plan_status = 'accepted'
            return True, (f'navplan {navplan_id} accepted ({len(waypoints)} waypoints, '
                          f'{segment_count(waypoints)} segments), ends {end_action}')

    def _navplan_blocked(self, waypoints, end_action):
        if not waypoints:
            return 'plan has no waypoints'
        if not self._map:
            return 'no map is loaded'
        if self._loc != 'localized':
            return f"robot is not localized (localization_status '{self._loc}')"
        shown = self._shown_state()
        if shown == 'station':
            return AT_STATION
        if shown not in ACCEPTING_STATES or self._plan is not None:
            return f"robot is '{shown}'; cancel the current goal and wait for 'canceled' first"
        return check_end_action(end_action, waypoints) or \
            check_waypoints(waypoints, self._map, self._map_ids)

    def station_release(self):
        """goaway_yasmin's /station_release: free the robot for new routes."""
        with self._lock:
            if not self._station:
                return False, 'not at a station'
            self._station = False
            if self._nav == 'station':
                self._nav = 'idle'
            return True, 'released from station'

    def cancel(self):
        with self._lock:
            if self._nav == 'map_switching':
                return False, 'switching map; cancel once the next segment is under way'
            if self._plan is None:
                return False, 'nothing to cancel'
            dispatched = self._plan_status == 'executing'
            self._end_plan('cancelled')
            if dispatched:
                self._nav = 'canceled'
            return True, 'cancel requested'

    # -- video analytics and sound ------------------------------------------------------

    def set_va(self, on, detect=()):
        with self._lock:
            self._va = list(detect) if on else []
            return True, f'video analytics on: {", ".join(self._va)}' if on \
                else 'video analytics off'

    def set_sound(self, on, clip='', play=''):
        with self._lock:
            # A clip played once is over right away here
            self._sound = {'clip': clip, 'play': play} if on and play != 'once' else None
            return True, f'playing {clip} ({play})' if on else 'sound off'

    def va_on(self):
        with self._lock:
            return bool(self._va)

    def sees(self, kind):
        with self._lock:
            return kind in self._va

    # -- faults -------------------------------------------------------------------------

    def fall(self):
        """Robot down: not walking, auto-paused; the route is held, as goaway's controller does."""
        with self._lock:
            self._walking = False
            self._mode = 'damping'
            self._paused = True

    def stand_up(self):
        with self._lock:
            self._walking = True
            self._mode = 'balance_stand'

    def fail_goal(self):
        """nav2 gives up on the running route."""
        with self._lock:
            if self._plan is None or self._plan_status != 'executing':
                return False, 'nothing to fail'
            self._drop_switch()
            self._end_plan('errored')
            self._nav = 'navigation_failed'
            return True, 'goal failed'

    def lose_localization(self):
        with self._lock:
            if self._plan is not None:
                self._drop_switch()
                self._end_plan('errored')
            if self._nav != 'initializing':
                self._nav = 'unlocalized'
            self._loc = 'localization_lost'

    def _drop_switch(self):
        if self._job is not None and self._job['kind'] == 'switch':
            self._job = None
            self._loc = 'localized'

    # -- driving ------------------------------------------------------------------------

    def _end_plan(self, status):
        self._plan = None
        self._follower = None
        self._plan_status = status
        self._wp_index = -1

    def _start_segment(self, first):
        """Drive from plan index `first` to the next map change or the plan's end."""
        wps = self._plan
        stop = next((i for i in range(first, len(wps)) if switches_map(wps[i])), len(wps) - 1)
        targets = [target_of(wps[i], final=(i == len(wps) - 1 and not switches_map(wps[i])))
                   for i in range(first, stop + 1)]
        self._seg_base, self._seg_stop = first, stop
        self._follower = Follower(self.cfg.vmax, self.cfg.wmax)
        self._follower.start(self._pose, targets)
        self._wp_index = first

    def _dispatch(self):
        self._plan_status = 'executing'
        self._wp_count = len(self._plan)
        only = self._plan[0]
        if len(self._plan) == 1 and not switches_map(only) and already_there(self._pose, only):
            # goaway_yasmin skips nav2 for a one-waypoint route it already stands at
            self._wp_index = 0
            self._finish()
            return
        self._nav = 'navigating'
        self._start_segment(0)

    def _finish(self):
        """The route is done: land in its end_action's state."""
        self._station = self._end_action == 'station'
        self._end_plan('completed')
        self._nav = END_STATES.get(self._end_action, 'idle')

    def _drive(self, sim):
        f = self._follower
        if f is None or self._nav != 'navigating' or self._paused or self._flags['stuck']:
            return
        for _ in range(max(1, round(sim / SUBSTEP))):
            if f.done:
                break
            self._pose = f.step(self._pose, SUBSTEP)
        self._wp_index = self._seg_base + f.reached
        if not f.done:
            return
        stop = self._seg_stop
        if switches_map(self._plan[stop]):
            self._follower = None
            self._nav = 'map_switching'
            self._loc = 'pending'
            self._job = {'kind': 'switch', 'left': PENDING_SEC, 'msw': stop}
        else:
            self._finish()

    def _finish_switch(self, job):
        new_map, x, y, yaw = arrival_pose(self._plan[job['msw']])
        self._map = new_map
        self._pose = Pose2(x, y, yaw)
        if self._flags['fail_next_switch']:
            self._flags['fail_next_switch'] = False
            self._loc = 'failed'
            self._end_plan('errored')
            self._nav = 'unlocalized'
            return
        self._loc = 'localized'
        nxt = job['msw'] + 1
        if nxt >= len(self._plan):
            self._finish()
            return
        self._nav = 'navigating'
        self._start_segment(nxt)

    # -- time ---------------------------------------------------------------------------

    def _set_loc(self, loc):
        """Localization status; the waiting states follow it as goaway_yasmin's do."""
        self._loc = loc
        if self._nav in WAITING_STATES:
            if loc != 'localized':
                self._nav = 'unlocalized'
            else:
                # The station hold outlives a localization loss, as in goaway_yasmin
                self._nav = 'station' if self._station else 'idle'

    def tick(self, dt):
        """Advance dt real seconds (scaled by the time scale)."""
        with self._lock:
            sim = dt * self._time_scale
            if self._plan is not None and self._plan_status == 'accepted':
                self._dispatch()
            self._drain(sim)
            self._drive(sim)
            self._run_job(sim)

    def _drain(self, sim):
        if self._nav == 'charging':
            # On its charger (paused or not): the battery fills
            self._battery = min(100.0, self._battery + CHARGE_RATE * sim)
            return
        if self._flags['battery_drain']:
            driving = self._nav == 'navigating' and not self._paused
            rate = DRAIN_DRIVING if driving else DRAIN_IDLE
            self._battery = max(0.0, self._battery - rate * sim)

    def _run_job(self, sim):
        job = self._job
        if job is None:
            return
        if job['kind'] == 'switch' and self._paused:
            return
        job['left'] -= sim
        if job['left'] > 1e-9:
            return
        self._job = None
        if job['kind'] == 'switch':
            self._finish_switch(job)
        elif job['kind'] == 'relocalize':
            if self._flags['relocalize_fails']:
                self._set_loc('failed')
                job['future'].set_result(
                    (False, 'Localization failed: confidence below threshold (mock fault)'))
            else:
                self._set_loc('localized')
                job['future'].set_result(
                    (True, f"Map '{self._map}' loaded; Localization succeeded (mock)"))

    # -- views --------------------------------------------------------------------------

    def status(self, now):
        """RobotMainStatus as C2 receives it (message_to_ordereddict shape)."""
        with self._lock:
            sec = int(now)
            p = self._pose
            return {
                'header': {'stamp': {'sec': sec, 'nanosec': int(round((now - sec) * 1e9))},
                           'frame_id': 'map'},
                'robot_info': {'robot_id': self.cfg.robot_id, 'type': 'quadruped',
                               'make': 'unitree_robotics', 'model': 'go2'},
                'pose': {'position': {'x': p.x, 'y': p.y, 'z': 0.0},
                         'orientation': quat_of(p.yaw)},
                'battery_percentage': int(math.floor(self._battery + 1e-6)),
                'robot_mode': self._mode,
                'navigation_state': self._shown_state(),
                'is_paused': self._paused,
                'localization_status': self._loc,
                'current_map_id': self._map,
                'current_navplan_id': self._plan_id,
                'current_navplan_status': self._plan_status,
                'navplan_waypoint_index': self._wp_index,
                'navplan_waypoint_count': self._wp_count,
                'c2_status': self._c2,
                'graph_maps_hash': self._maps_hash,
                'locomotion_policy': 'htx',
                'height_scan_lost': False,
                'walking_enabled': self._walking,
            }

    def view(self, now):
        with self._lock:
            out = self.status(now)
            out['flags'] = dict(self._flags)
            out['at_station'] = self._station
            out['time_scale'] = self._time_scale
            out['va'] = list(self._va)
            out['sound'] = dict(self._sound) if self._sound else None
            return out
