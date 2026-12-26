"""Live camera relay: frames are fetched only while someone watches, once for everyone."""

import asyncio
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from c2_fleet.cameras import CameraHub, parse_want
from c2_fleet.config import Settings
from c2_fleet.main import create_app
from c2_fleet.registry import RobotRegistry

from conftest import register


class Robots:
    """The robots' camera pages: counts what C2 asks for."""

    def __init__(self):
        self.asked, self.answer = [], None

    def __call__(self, request):
        self.asked.append(str(request.url))
        if self.answer is not None:
            return self.answer(request)
        return httpx.Response(200, content=b'jpeg%d' % len(self.asked))


@pytest.fixture
def fleet():
    registry = RobotRegistry()
    register(registry, 'r1')
    registry.handshake('r1', {}, '10.0.0.5', 3001, 9090, 1.0, cameras=['front', 'rear'])
    robots = Robots()
    return registry, robots, CameraHub(registry, transport=httpx.MockTransport(robots), retry_sec=0.05)


class Screen:
    """A browser: keeps what it was sent."""

    def __init__(self, hub):
        self.got, self.viewer = [], hub.viewer()

    async def run(self):
        async for message in self.viewer.messages():
            self.got.append(message)

    def frames(self, camera='front'):
        return [m for m in self.got if isinstance(m, bytes) and decode(m)[0]['camera'] == camera]

    def errors(self):
        return [m['error'] for m in self.got if isinstance(m, dict)]


def decode(message):
    n = int.from_bytes(message[:2], 'big')
    return json.loads(message[2:2 + n]), message[2 + n:]


def play(hub, go, screens=1):
    async def main():
        all_ = [Screen(hub) for _ in range(screens)]
        tasks = [asyncio.create_task(s.run()) for s in all_]
        try:
            await go(*all_)
        finally:
            for s in all_:
                s.viewer.close()
            for t in tasks:
                t.cancel()
            await hub.close()
    asyncio.run(main())


def test_frames_only_while_watched(fleet):
    _, robots, hub = fleet

    async def go(s):
        await asyncio.sleep(0.05)
        assert robots.asked == []
        s.viewer.want({('r1', 'front'): 20})
        await asyncio.sleep(0.2)
        assert robots.asked[0] == 'http://10.0.0.5:3001/camera/front.jpg'
        head, data = decode(s.frames()[0])
        assert head == {'robot': 'r1', 'camera': 'front'} and data == b'jpeg1'
        s.viewer.want({})
        await asyncio.sleep(0.05)
        n = len(robots.asked)
        await asyncio.sleep(0.2)
        assert len(robots.asked) == n
    play(hub, go)


def test_each_feed_has_its_own_rate(fleet):
    _, robots, hub = fleet

    async def go(s):
        s.viewer.want({('r1', 'front'): 20, ('r1', 'rear'): 2})
        await asyncio.sleep(0.9)
        assert len(s.frames('front')) >= 9
        assert 1 <= len(s.frames('rear')) <= 3
    play(hub, go)


def test_two_screens_cost_the_robot_one_stream(fleet):
    _, robots, hub = fleet

    async def go(a, b):
        a.viewer.want({('r1', 'front'): 20})
        b.viewer.want({('r1', 'front'): 2})
        await asyncio.sleep(0.9)
        assert len(robots.asked) <= 20
        assert len(a.frames()) >= 9 and 1 <= len(b.frames()) <= 3
        a.viewer.close()
        await asyncio.sleep(0.1)
        n = len(robots.asked)
        await asyncio.sleep(0.9)
        assert 1 <= len(robots.asked) - n <= 3    # the slow screen's rate is enough now
    play(hub, go, screens=2)


def test_a_lost_camera_says_why_and_comes_back(fleet):
    _, robots, hub = fleet
    robots.answer = lambda _r: httpx.Response(503, json={'error': 'no frames from front'})

    async def go(s):
        s.viewer.want({('r1', 'front'): 20})
        await asyncio.sleep(0.2)
        assert s.errors() == ['no frames from front'] and not s.frames()   # told once
        robots.answer = None
        await asyncio.sleep(0.3)
        assert s.frames()
    play(hub, go)


def test_a_late_viewer_hears_why_too(fleet):
    _, robots, hub = fleet
    robots.answer = lambda _r: httpx.Response(503, json={'error': 'no frames from front'})

    async def go(a, b):
        a.viewer.want({('r1', 'front'): 20})
        await asyncio.sleep(0.1)
        b.viewer.want({('r1', 'front'): 20})
        await asyncio.sleep(0.2)
        assert b.errors() == ['no frames from front']
    play(hub, go, screens=2)


def test_unreachable_and_odd_answers_are_errors(fleet):
    _, robots, hub = fleet

    def broken(_r):
        raise httpx.ConnectError('nope')

    async def go(s):
        robots.answer = broken
        s.viewer.want({('r1', 'front'): 20})
        await asyncio.sleep(0.15)
        robots.answer = lambda _r: httpx.Response(200, content=b'x' * 5_000_000)
        await asyncio.sleep(0.15)
        robots.answer = lambda _r: httpx.Response(404, content=b'<html>')
        await asyncio.sleep(0.15)
        assert s.errors() == ['robot not reachable', 'picture too large', 'no camera feed (404)']
        assert not s.frames()
    play(hub, go)


def test_never_asks_a_robot_for_a_camera_it_does_not_have(fleet):
    _, robots, hub = fleet

    async def go(s):
        s.viewer.want({('r1', 'thermal'): 20, ('r9', 'front'): 20})
        await asyncio.sleep(0.15)
        assert robots.asked == []
        assert sorted(s.errors()) == ['this robot has no such camera', 'unknown robot']
    play(hub, go)


def test_a_slow_screen_gets_the_newest_frame_not_a_backlog(fleet):
    _, robots, hub = fleet

    async def main():
        v = hub.viewer()
        v.want({('r1', 'front'): 20})
        await asyncio.sleep(0.4)
        messages = v.messages()
        first = await anext(messages)
        assert decode(first)[1] == b'jpeg%d' % len(robots.asked) and len(robots.asked) > 3
        await messages.aclose()
        v.close()
        await hub.close()
    asyncio.run(main())


def test_parse_want():
    ok = {'want': [{'robot': 'r1', 'camera': 'front', 'fps': 10}, {'robot': 'r1', 'camera': 'rear', 'fps': 99}]}
    assert parse_want(ok) == {('r1', 'front'): 10, ('r1', 'rear'): 15}
    for bad in (None, [], {}, {'want': 1}, {'want': [1]}, {'want': [{'robot': 'r1'}]},
                {'want': [{'robot': 'r1', 'camera': '../x', 'fps': 1}]},
                {'want': [{'robot': 'r1', 'camera': 'front', 'fps': 0}]},
                {'want': [{'robot': 'r1', 'camera': 'front', 'fps': 'x'}]},
                {'want': [{'robot': 'r1', 'camera': 'front', 'fps': float('nan')}]},
                {'want': [{'robot': 'r1', 'camera': f'c{i}', 'fps': 1} for i in range(65)]}):
        with pytest.raises(ValueError):
            parse_want(bad)


def test_the_socket(fleet):
    registry, robots, hub = fleet
    app = create_app(Settings(mongo_url='mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300'),
                     registry=registry, cameras=hub)
    with TestClient(app) as client, client.websocket_connect('/cameras') as ws:
        ws.send_text('not json')            # ignored, the socket stays
        ws.send_json({'want': [{'robot': 'r1', 'camera': 'front', 'fps': 10}]})
        assert decode(ws.receive_bytes())[0] == {'robot': 'r1', 'camera': 'front'}
