"""The mock robot's side of a mission: mission_core runs it, this gives it the mock's body."""

from datetime import datetime
import time

from c2_mock.photos import snapshot_jpeg
from c2_mock.robot import done_future


class Body:
    """What the executor needs from its robot (goaway's mission_executor node does it over ROS)."""

    def __init__(self, robot):
        self._robot = robot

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
        s = self._robot.status(time.time())
        p = s['pose']['position']
        lines = [f"map {s['current_map_id'] or '-'}", f"x {p['x']:.2f}  y {p['y']:.2f}",
                 datetime.now().astimezone().isoformat(timespec='seconds')]
        folder.mkdir(parents=True, exist_ok=True)
        for cam in cameras:
            (folder / f'{cam}.jpg').write_bytes(
                snapshot_jpeg(self._robot.cfg.robot_id, cam, lines))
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
