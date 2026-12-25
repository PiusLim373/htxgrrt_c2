import json
import os
import socket
import tempfile
import threading
import time

import pytest

from c2_mock.contract import C2Refused
from c2_mock.link import Link, LinkConfig
from c2_mock.robot import Config, Robot

REPLY = {'map_ids': ['A', 'B'], 'expected_hash': 'h1', 'base_url': 'http://172.30.0.1:3010/api/c2maps',
         'mqtt': {'host': '172.30.0.1', 'port': 1883}}
RID = 'mock_01'


class Inline:
    """Runs submitted work at once (no worker threads)."""

    def submit(self, fn, *args):
        fn(*args)

    def shutdown(self, **_kw):
        pass


class FakeClient:

    def __init__(self, robot_id, on_message):
        self.robot_id = robot_id
        self.on_message = on_message
        self.published = []
        self.connected = False
        self.target = None
        self.calls = []

    def connect_async(self, host, port, keepalive, clean_start):
        self.target = (host, port)
        self.connected = True

    def loop_start(self):
        self.calls.append('loop_start')

    def loop_stop(self):
        self.calls.append('loop_stop')

    def reconnect(self):
        self.calls.append('reconnect')
        self.connected = True

    def is_connected(self):
        return self.connected

    def publish(self, topic, payload, qos=0, retain=False, properties=None):
        self.published.append({'topic': topic, 'payload': payload, 'qos': qos,
                               'retain': retain, 'properties': properties})

        class Info:
            def wait_for_publish(self, timeout=None):
                pass
        return Info()

    def disconnect(self):
        self.calls.append('disconnect')
        self.connected = False

    def drop(self):
        self.calls.append('drop')
        self.connected = False

    def on(self, topic):
        return [p for p in self.published if p['topic'] == topic]


class FakePost:

    def __init__(self, *results):
        self.results = list(results)
        self.calls = []

    def __call__(self, url, body, timeout):
        self.calls.append((url, body))
        r = self.results.pop(0) if len(self.results) > 1 else self.results[0]
        if isinstance(r, Exception):
            raise r
        return r


def make_link(post=None, cameras=('front',)):
    robot = Robot(Config(robot_id=RID, cameras=cameras))
    clients = []

    def factory(robot_id, on_message):
        c = FakeClient(robot_id, on_message)
        clients.append(c)
        return c

    link = Link(robot, LinkConfig(c2_ip='172.30.0.1', missions_dir=tempfile.mkdtemp()),
                post=post or FakePost(REPLY),
                mqtt_factory=factory, executor=Inline(), retry_sec=0.01)
    return robot, link, clients


def connect(link):
    link.start()
    deadline = time.time() + 2
    while link.view()['handshake'] != 'ok' and time.time() < deadline:
        time.sleep(0.01)
    assert link.view()['handshake'] == 'ok'


def cmd(link, kind, request_id='r1', **args):
    link.on_message(f'htxgrrt/v1/{RID}/cmd/{kind}',
                    json.dumps({'request_id': request_id, **args}).encode())


def replies(client):
    return [json.loads(p['payload']) for p in client.on(f'htxgrrt/v1/{RID}/reply')]


def test_handshake_then_connect():
    post = FakePost(REPLY)
    robot, link, clients = make_link(post)
    connect(link)
    url, body = post.calls[0]
    assert url == 'http://172.30.0.1:3010/api/fleet/handshake'
    assert body['robot_id'] == RID and body['ui_port'] == 3001 and body['cameras'] == ['front']
    assert body['robot_info'] == {'type': 'quadruped', 'make': 'unitree_robotics', 'model': 'go2'}
    s = robot.status(0.0)
    assert s['c2_status'] == 'connected' and s['graph_maps_hash'] == 'h1'
    assert clients[0].target == ('172.30.0.1', 1883)


def test_handshake_retry_on_403():
    post = FakePost(C2Refused('robot mock_01 is not registered'))
    _, link, _ = make_link(post)
    link.start()
    deadline = time.time() + 2
    while len(post.calls) < 3 and time.time() < deadline:
        time.sleep(0.01)
    assert len(post.calls) >= 3
    assert 'not registered' in link.view()['last_error']
    assert link.view()['handshake'] == 'pending'
    link.shutdown()


def test_status_published():
    _, link, clients = make_link()
    connect(link)
    link.publish_status()
    msgs = clients[0].on(f'htxgrrt/v1/{RID}/status')
    assert len(msgs) == 1 and msgs[0]['qos'] == 0
    assert json.loads(msgs[0]['payload'])['robot_info']['robot_id'] == RID


def test_command_reply():
    robot, link, clients = make_link()
    connect(link)
    cmd(link, 'pause', paused=False)
    pub = clients[0].on(f'htxgrrt/v1/{RID}/reply')
    assert len(pub) == 1 and pub[0]['qos'] == 1
    assert pub[0]['properties'].CorrelationData == b'r1'
    assert replies(clients[0])[0] == {'request_id': 'r1', 'success': True,
                                      'message': 'Unpaused: nav cmd_vel drives, UI cmd_vel ignored'}
    assert robot.status(0.0)['is_paused'] is False
    assert link.view()['log'][-1]['kind'] == 'pause'


def test_duplicate_request_runs_once():
    _, link, clients = make_link()
    connect(link)
    cmd(link, 'pause', request_id='same', paused=False)
    cmd(link, 'pause', request_id='same', paused=False)
    assert len(replies(clients[0])) == 1


def test_bad_command_answered():
    _, link, clients = make_link()
    connect(link)
    cmd(link, 'x')
    assert replies(clients[0])[0]['message'] == "bad command: unknown command kind 'x'"


def test_command_before_handshake_refused():
    _, link, clients = make_link()
    link.on_message(f'htxgrrt/v1/{RID}/cmd/cancel', b'{"request_id": "r1"}')
    assert clients == []  # nothing to reply on


def test_reply_dropped_while_network_lost():
    robot, link, clients = make_link()
    connect(link)
    c = clients[0]
    link.network_lost()
    assert 'loop_stop' in c.calls
    cmd(link, 'pause', paused=False)
    link.publish_status()
    assert c.published == [] or all('reply' not in p['topic'] and 'status' not in p['topic']
                                   for p in c.published)
    assert robot.status(0.0)['is_paused'] is False
    assert link.view()['mqtt'] == 'network lost'
    link.recover()
    assert c.calls[-2:] == ['reconnect', 'loop_start']
    link.publish_status()
    assert len(c.on(f'htxgrrt/v1/{RID}/status')) == 1


def test_stack_restart():
    post = FakePost(REPLY)
    robot, link, clients = make_link(post)
    connect(link)
    cmd(link, 'pause', paused=False)
    link.stack_restart()
    deadline = time.time() + 2
    while len(clients) < 2 and time.time() < deadline:
        time.sleep(0.01)
    assert 'drop' in clients[0].calls and 'disconnect' not in clients[0].calls
    assert len(post.calls) == 2 and len(clients) == 2
    s = robot.status(0.0)
    assert s['current_navplan_id'] == 0 and s['is_paused'] is True
    assert s['c2_status'] == 'connected'


def test_photos():
    post = FakePost(REPLY)
    _, link, clients = make_link(post)
    connect(link)
    post.results = [{'ok': True}]
    cmd(link, 'photos', upload_path='/api/fleet/photos/tok_1')
    url, body = post.calls[-1]
    assert url == 'http://172.30.0.1:3010/api/fleet/photos/tok_1'
    frames = body['frames']
    assert [f['camera'] for f in frames] == ['front'] and frames[0]['format'] == 'jpeg'
    import base64
    assert base64.b64decode(frames[0]['data'])[:2] == b'\xff\xd8'
    r = replies(clients[0])[0]
    assert r['success'] and r['count'] == 1 and r['message'] == '1 photo saved'


def test_photos_without_cameras():
    _, link, clients = make_link(cameras=())
    connect(link)
    cmd(link, 'photos', upload_path='/api/fleet/photos/tok_1')
    r = replies(clients[0])[0]
    assert r == {'request_id': 'r1', 'success': False, 'message': 'this robot has no cameras',
                 'count': 0}


def test_relocalize_waits_for_tick():
    robot = Robot(Config(robot_id=RID))
    clients = []
    link = Link(robot, LinkConfig(c2_ip='172.30.0.1', missions_dir=tempfile.mkdtemp()),
                post=FakePost(REPLY),
                mqtt_factory=lambda rid, cb: clients.append(FakeClient(rid, cb)) or clients[-1],
                retry_sec=0.01)
    connect(link)
    stop = threading.Event()

    def ticker():
        while not stop.is_set():
            robot.tick(0.2)
            time.sleep(0.01)
    threading.Thread(target=ticker, daemon=True).start()
    try:
        cmd(link, 'relocalize', map_id='A', x=1.0, y=0.0, yaw=0.0)
        deadline = time.time() + 5
        while not replies(clients[0]) and time.time() < deadline:
            time.sleep(0.02)
        assert replies(clients[0])[0]['success'] is True
    finally:
        stop.set()
        link.shutdown()


def broker_up():
    try:
        with socket.create_connection(('127.0.0.1', 1883), timeout=0.5):
            return True
    except OSError:
        return False


@pytest.mark.skipif(not (os.environ.get('MOCK_BROKER_TEST') and broker_up()),
                    reason='opt-in (MOCK_BROKER_TEST=1) and needs a broker on 127.0.0.1:1883')
def test_broker_roundtrip():
    import paho.mqtt.client as mqtt
    from c2_mock.link import build_client
    rid = 'mock_selftest'
    got = []
    sub = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, protocol=mqtt.MQTTv5)
    sub.on_message = lambda _c, _u, m: got.append((m.topic, m.payload))
    sub.connect('127.0.0.1', 1883)
    sub.subscribe(f'htxgrrt/v1/{rid}/#')
    sub.loop_start()
    client = build_client(rid, lambda *_a: None)
    client.connect_async('127.0.0.1', 1883, keepalive=10, clean_start=True)
    client.loop_start()
    try:
        deadline = time.time() + 5
        while not client.is_connected() and time.time() < deadline:
            time.sleep(0.05)
        client.publish(f'htxgrrt/v1/{rid}/status', b'{}', qos=0)
        while len(got) < 2 and time.time() < deadline:
            time.sleep(0.05)
        topics = [t for t, _ in got]
        assert f'htxgrrt/v1/{rid}/connection' in topics and f'htxgrrt/v1/{rid}/status' in topics
    finally:
        client.publish(f'htxgrrt/v1/{rid}/connection', b'', qos=1, retain=True).wait_for_publish(2)
        client.disconnect()
        client.loop_stop()
        sub.loop_stop()


def test_recover_without_loss_does_nothing():
    _, link, clients = make_link()
    connect(link)
    link.recover()
    assert 'reconnect' not in clients[0].calls


def test_handshake_success_clears_error():
    post = FakePost(C2Refused('robot mock_01 is not registered'), REPLY)
    _, link, _ = make_link(post)
    connect(link)
    assert link.view()['last_error'] == ''
