"""The mock robot's side of a mission: mission_core runs it, this gives it the mock's body."""

import time

from c2_mock.photos import camera_jpegs
from c2_mock.robot import done_future


class Body:
    """What the executor needs from its robot (goaway's mission_executor node does it over ROS)."""

    def __init__(self, robot, in_view=lambda: None):
        """in_view(): the anomaly the cameras show now, or None."""
        self._robot = robot
        self._in_view = in_view

    def pose(self):
        s = self._robot.status(0.0)
        if not s['current_map_id']:
            return None
        p = s['pose']['position']
        return {'map': s['current_map_id'], 'x': p['x'], 'y': p['y']}

    def nav(self):
        s = self._robot.status(0.0)
        return {'navplan_id': s['current_navplan_id'], 'status': s['current_navplan_status'],
                'paused': s['is_paused']}

    def va_on(self):
        return self._robot.va_on()

    def photos(self, folder):
        cameras = self._robot.cfg.cameras
        if not cameras:
            return done_future((False, 'this robot has no cameras', 0))
        now = time.time()
        folder.mkdir(parents=True, exist_ok=True)
        for cam, jpeg in camera_jpegs(self._robot.status(now), cameras, now, self._in_view()):
            (folder / f'{cam}.jpg').write_bytes(jpeg)
        return done_future((True, 'ok', len(cameras)))

    def va(self, on, detect):
        return done_future(self._robot.set_va(on, detect))

    def sound(self, on, clip, play):
        return done_future(self._robot.set_sound(on, clip, play))

    def stop(self):
        return done_future(self._robot.cancel())

    def pause(self, on):
        return done_future(self._robot.pause(on))


def drive(executor, robot, args):
    """Take C2's navplan. One that belongs to a mission is driven only if that still wants it."""
    leg = args.get('mission')
    if leg:
        ok, message = executor.command('leg', {**leg, 'navplan_id': args['navplan_id']}).result(1)
        if not ok:
            return False, message
    return robot.navplan(args['navplan_id'], args['waypoints'], args.get('end_action', ''))
