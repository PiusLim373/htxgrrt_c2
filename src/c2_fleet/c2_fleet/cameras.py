"""Live camera views: frames fetched from the robots only while a browser shows them.

A browser says which feeds are on its screen and how fast (want). Each feed is fetched once, at
the fastest rate any browser wants, and passed on to all of them. One picture is asked for after
the other, so a slow link gives fewer frames, not older ones. Getting a frame off a robot is all
in _fetch: GET http://<robot>:<ui_port>/camera/<camera>.jpg.
"""

import asyncio
import json
import logging
import math
import re
import time

import httpx

log = logging.getLogger('c2_fleet')

MAX_FPS = 15
MAX_FEEDS = 64
MAX_FRAME_BYTES = 4 * 1024 * 1024
FETCH_TIMEOUT_SEC = 3.0
RETRY_SEC = 1.0
EARLY = 0.8     # a frame this close to its turn (as a part of the period) still goes out
NAME = re.compile(r'^[A-Za-z0-9_]{1,64}$')


class NoFrame(Exception):
    pass


def parse_want(data):
    """A browser's {"want": [{robot, camera, fps}]} as {(robot, camera): fps}; else ValueError."""
    want = data.get('want') if isinstance(data, dict) else None
    if not isinstance(want, list) or len(want) > MAX_FEEDS:
        raise ValueError('want must be a list of feeds')
    out = {}
    for w in want:
        if not isinstance(w, dict):
            raise ValueError('a feed must be an object')
        robot, camera, fps = w.get('robot'), w.get('camera'), w.get('fps')
        if not all(isinstance(x, str) and NAME.match(x) for x in (robot, camera)):
            raise ValueError('bad robot or camera')
        if isinstance(fps, bool) or not isinstance(fps, (int, float)) or not math.isfinite(fps) \
                or fps <= 0:
            raise ValueError('bad fps')
        out[robot, camera] = min(fps, MAX_FPS)
    return out


class Viewer:
    """One browser. Holds only the newest message of each feed, so a slow one never lags behind."""

    def __init__(self, hub):
        self._hub = hub
        self._want = {}
        self._next = {}      # feed -> when its next frame is due
        self._waiting = {}   # feed -> message not sent yet
        self._ready = asyncio.Event()

    def fps(self, feed):
        return self._want.get(feed)

    def want(self, feeds):
        self._want = dict(feeds)
        for kept in (self._next, self._waiting):
            for feed in [f for f in kept if f not in feeds]:
                del kept[feed]
        self._hub.update()

    def offer(self, feed, message, now):
        """Take a frame when this feed's turn has come."""
        fps = self._want.get(feed)
        if fps is None or now < self._next.get(feed, 0.0):
            return
        self._next[feed] = now + EARLY / fps
        self.tell(feed, message)

    def tell(self, feed, message):
        if feed in self._want:
            self._waiting[feed] = message
            self._ready.set()

    async def messages(self):
        """Frames (bytes) and errors (dict), as they come."""
        while True:
            await self._ready.wait()
            self._ready.clear()
            while self._waiting:
                yield self._waiting.pop(next(iter(self._waiting)))

    def close(self):
        self._want = {}
        self._hub.drop(self)


class CameraHub:

    def __init__(self, registry, transport=None, retry_sec=RETRY_SEC):
        self._registry = registry
        self._transport = transport
        self._retry = retry_sec
        self._http = None
        self._viewers = set()
        self._tasks = {}     # feed -> the task fetching it
        self._errors = {}    # feed -> why it has no picture now
        self._changed = {}   # feed -> set when its wanted rate may have changed

    def viewer(self):
        v = Viewer(self)
        self._viewers.add(v)
        return v

    def drop(self, viewer):
        self._viewers.discard(viewer)
        self.update()

    def _fps(self, feed):
        return max((v.fps(feed) or 0 for v in self._viewers), default=0)

    def update(self):
        """Fetch what is wanted now, and nothing else."""
        wanted = {f for v in self._viewers for f in v._want}
        for feed in [f for f in self._tasks if f not in wanted]:
            self._tasks.pop(feed).cancel()
            self._errors.pop(feed, None)
            self._changed.pop(feed, None)
        for feed in wanted:
            if feed in self._tasks:
                self._changed[feed].set()
                if feed in self._errors:
                    self._tell(feed, self._errors[feed])
            else:
                self._changed[feed] = asyncio.Event()
                self._tasks[feed] = asyncio.create_task(self._run(feed, self._changed[feed]))

    def _tell(self, feed, error):
        for v in self._viewers:
            v.tell(feed, {'robot': feed[0], 'camera': feed[1], 'error': error})

    async def _run(self, feed, changed):
        head = json.dumps({'robot': feed[0], 'camera': feed[1]}).encode()
        head = len(head).to_bytes(2, 'big') + head
        while True:
            start = time.monotonic()
            try:
                frame = head + await self._fetch(*feed)
            except NoFrame as exc:
                if self._errors.get(feed) != str(exc):
                    self._errors[feed] = str(exc)
                    self._tell(feed, str(exc))
                await asyncio.sleep(self._retry)
                continue
            except Exception:  # noqa: BLE001  one bad frame must not end the feed
                log.exception('camera %s/%s failed', *feed)
                await asyncio.sleep(self._retry)
                continue
            self._errors.pop(feed, None)
            now = time.monotonic()
            for v in list(self._viewers):
                v.offer(feed, frame, now)
            # Until the next one is due; sooner when someone wants it faster meanwhile
            while (left := start + 1 / max(self._fps(feed), 0.1) - time.monotonic()) > 0:
                changed.clear()
                try:
                    await asyncio.wait_for(changed.wait(), left)
                except TimeoutError:
                    break

    async def _fetch(self, robot_id, camera):
        r = self._registry.get(robot_id, time.time())
        if r is None:
            raise NoFrame('unknown robot')
        if camera not in r['cameras']:
            raise NoFrame('this robot has no such camera')
        if self._http is None:
            self._http = httpx.AsyncClient(transport=self._transport, timeout=FETCH_TIMEOUT_SEC,
                                           trust_env=False)
        try:
            async with self._http.stream('GET', f'{r["ui_url"]}/camera/{camera}.jpg') as res:
                data = b''
                async for part in res.aiter_bytes():
                    data += part
                    if len(data) > MAX_FRAME_BYTES:
                        raise NoFrame('picture too large')
        except httpx.HTTPError as exc:
            raise NoFrame('robot not reachable') from exc
        if res.status_code != 200:
            try:
                error = json.loads(data)['error']
            except (ValueError, KeyError, TypeError):
                error = None
            raise NoFrame(error if isinstance(error, str)
                          else f'no camera feed ({res.status_code})')
        if not data:
            raise NoFrame('empty picture')
        return data

    async def close(self):
        tasks, self._tasks = list(self._tasks.values()), {}
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if self._http is not None:
            await self._http.aclose()
            self._http = None
