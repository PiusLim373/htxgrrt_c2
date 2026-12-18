"""Motion: straight-line global path between targets, followed by a simplified regulated pure pursuit."""

from collections import namedtuple
import math

Pose2 = namedtuple('Pose2', 'x y yaw')
# yaw None: no final heading
Target = namedtuple('Target', 'x y yaw')

REACH_INTERMEDIATE = 0.3
REACH_FINAL = 0.1
YAW_TOL = 0.05
LOOKAHEAD_TIME = 1.0
LOOKAHEAD_MIN = 0.3
LOOKAHEAD_MAX = 0.9
REGULATE_RADIUS = 0.9
APPROACH_DIST = 0.6
MIN_APPROACH_SPEED = 0.05
ROTATE_ABOVE = math.radians(45)
PROGRESS_WINDOW = 40


def wrap(a):
    return math.atan2(math.sin(a), math.cos(a))


def _piece(a, b, step):
    """Points after a, up to and including b, spaced <= step (empty when a == b)."""
    length = math.dist(a, b)
    if length < 1e-9:
        return []
    n = max(1, math.ceil(length / step - 1e-9))
    pts = [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(1, n)]
    pts.append(b)
    return pts


def densify(points, step=0.05):
    """Polyline through points, spaced <= step; zero-length pieces dropped."""
    if not points:
        return []
    out = [points[0]]
    for b in points[1:]:
        out.extend(_piece(out[-1], b, step))
    return out


class Follower:

    def __init__(self, vmax, wmax):
        self.vmax = vmax
        self.wmax = wmax
        self.targets = []
        self.reached = 0
        self.done = True

    def start(self, pose, targets):
        self.targets = list(targets)
        self._path = [(pose.x, pose.y)]
        self._tidx = []
        for t in self.targets:
            self._path.extend(_piece(self._path[-1], (t.x, t.y), 0.05))
            self._tidx.append(len(self._path) - 1)
        self._progress = 0
        self._v = 0.0
        self._at_goal = False
        self.reached = 0
        self.done = not self.targets

    def _update_progress(self, pose):
        hi = min(len(self._path), self._progress + PROGRESS_WINDOW + 1)
        best = min(range(self._progress, hi),
                   key=lambda i: math.dist(self._path[i], (pose.x, pose.y)))
        self._progress = best

    def step(self, pose, dt):
        """One substep of dt seconds; returns the new pose."""
        if self.done:
            return pose
        n = len(self.targets)
        self._update_progress(pose)
        while self.reached < n - 1:
            t = self.targets[self.reached]
            if (math.hypot(pose.x - t.x, pose.y - t.y) < REACH_INTERMEDIATE
                    or self._progress >= self._tidx[self.reached]):
                self.reached += 1
            else:
                break

        goal = self.targets[-1]
        d_goal = math.hypot(goal.x - pose.x, goal.y - pose.y)
        if self._at_goal or d_goal <= REACH_FINAL:
            self._at_goal = True
            self._v = 0.0
            if goal.yaw is None:
                return self._finish(pose)
            err = wrap(goal.yaw - pose.yaw)
            if abs(err) <= YAW_TOL:
                return self._finish(pose)
            turn = max(-self.wmax * dt, min(self.wmax * dt, err))
            return Pose2(pose.x, pose.y, wrap(pose.yaw + turn))

        look_dist = max(LOOKAHEAD_MIN, min(LOOKAHEAD_MAX, self._v * LOOKAHEAD_TIME))
        look = (goal.x, goal.y)
        for i in range(self._progress, len(self._path)):
            if math.dist(self._path[i], (pose.x, pose.y)) >= look_dist:
                look = self._path[i]
                break
        alpha = wrap(math.atan2(look[1] - pose.y, look[0] - pose.x) - pose.yaw)

        if abs(alpha) > ROTATE_ABOVE:
            v, w = 0.0, math.copysign(self.wmax, alpha)
        else:
            k = 2.0 * math.sin(alpha) / look_dist
            v = self.vmax
            if abs(k) > 1.0 / REGULATE_RADIUS:
                v *= (1.0 / abs(k)) / REGULATE_RADIUS
            v = min(v, max(MIN_APPROACH_SPEED, self.vmax * d_goal / APPROACH_DIST))
            w = max(-self.wmax, min(self.wmax, v * k))
        self._v = v

        if v * dt >= d_goal:
            return Pose2(goal.x, goal.y, wrap(pose.yaw + w * dt))
        yaw_mid = pose.yaw + w * dt / 2
        return Pose2(pose.x + v * dt * math.cos(yaw_mid), pose.y + v * dt * math.sin(yaw_mid),
                     wrap(pose.yaw + w * dt))

    def _finish(self, pose):
        self.done = True
        self.reached = len(self.targets)
        return pose
