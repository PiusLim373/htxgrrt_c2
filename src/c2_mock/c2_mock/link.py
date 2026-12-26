"""The mock's C2 link: handshake over HTTP, then status, commands and replies over MQTT.

Same behaviour as goaway's robot_agent, with the robot's ROS services replaced by Robot calls, and
the mission executor (mission_core) running here too.
Also the page's connection faults: network lost, recover and stack restart.
"""

from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor, TimeoutError as FutureTimeout
from dataclasses import dataclass
from datetime import datetime
import json
import tempfile
import threading
import time
import uuid

from c2_mock.contract import (
    C2Refused, command_topic, connection_topic, handshake_body, handshake_url, mission_topic,
    parse_command, parse_handshake_reply, photo_body, post_json, reply_payload, reply_topic,
    SeenIds, status_topic, upload_result)
from c2_mock.mission import Body, drive
from c2_mock.photos import camera_jpegs, live_jpeg
from mission_core.executor import MissionExecutor
from mission_core.flow import find, step_name
from mission_core.store import Store
import paho.mqtt.client as mqtt
from paho.mqtt.packettypes import PacketTypes
from paho.mqtt.properties import Properties

HANDSHAKE_TIMEOUT_SEC = 3.0
RELOCALIZE_WAIT_SEC = 65.0
UPLOAD_TIMEOUT_SEC = 8.0
MISSION_UPLOAD_TIMEOUT_SEC = 60.0
MISSION_WAIT_SEC = 8.0
COMMAND_WORKERS = 4
LOG_LEN = 20
SIGHT_SEC = 20.0       # how long the camera shows an anomaly nobody has to resolve


@dataclass
class LinkConfig:
    c2_ip: str
    c2_port: int = 3010
    ui_port: int = 3001
    rosbridge_port: int = 9090
    missions_dir: str = '/tmp/missions'


class MockMqttClient(mqtt.Client):

    def drop(self):
        """Lose the connection without DISCONNECT, so the broker sends the will."""
        self.loop_stop()
        sock = self.socket()
        if sock is not None:
            sock.close()


def build_client(robot_id, on_message):
    """MQTT client as goaway's robot_agent builds it: will, online on connect, commands in."""
    conn = connection_topic(robot_id)
    client = MockMqttClient(mqtt.CallbackAPIVersion.VERSION2, client_id=f'robot_{robot_id}',
                            protocol=mqtt.MQTTv5)
    client.will_set(conn, json.dumps({'state': 'offline'}), qos=1, retain=True)
    client.reconnect_delay_set(min_delay=1, max_delay=10)

    def on_connect(c, _userdata, _flags, reason_code, _props):
        if reason_code.is_failure:
            return
        c.subscribe(command_topic(robot_id), qos=1)
        c.publish(conn, json.dumps({'state': 'online'}), qos=1, retain=True)

    client.on_connect = on_connect
    client.on_message = lambda _c, _userdata, msg: on_message(msg.topic, msg.payload)
    return client


def now_iso():
    return datetime.now().astimezone().isoformat(timespec='seconds')


class Link:

    def __init__(self, robot, cfg, post=post_json, mqtt_factory=build_client, executor=None,
                 retry_sec=2.0):
        self.robot = robot
        self.cfg = cfg
        self._post = post
        self._factory = mqtt_factory
        self._pool = executor or ThreadPoolExecutor(max_workers=COMMAND_WORKERS)
        self._retry = retry_sec
        self._lock = threading.Lock()
        self._client = None
        self._net_down = False
        self._handshake = 'pending'
        self._last_error = ''
        self._generation = 0
        self._stop = threading.Event()
        self._seen = SeenIds()
        self._sight = (None, 0.0)   # the last anomaly's kind and time
        self._log = deque(maxlen=LOG_LEN)
        self.mission = self._new_mission()

    # -- handshake ----------------------------------------------------------------------

    def start(self):
        with self._lock:
            self._generation += 1
            gen = self._generation
            self._handshake = 'pending'
        threading.Thread(target=self._handshake_loop, args=(gen,), daemon=True).start()

    def _handshake_loop(self, gen):
        url = handshake_url(self.cfg.c2_ip, self.cfg.c2_port)
        while not self._stop.is_set():
            with self._lock:
                if gen != self._generation:
                    return
            info = self.robot.status(time.time())['robot_info']
            body = handshake_body(
                self.robot.cfg.robot_id, {k: info[k] for k in ('type', 'make', 'model')},
                '', self.cfg.ui_port, self.cfg.rosbridge_port, cameras=self.robot.cfg.cameras,
                skills=('mission', *self.robot.cfg.skills))
            try:
                reply = parse_handshake_reply(self._post(url, body, HANDSHAKE_TIMEOUT_SEC))
            except C2Refused as exc:
                self._error(f'C2 refused: {exc}')
            except OSError as exc:
                self._error(f'C2 not reachable at {url}: {exc}')
            except ValueError as exc:
                self._error(f'bad C2 reply: {exc}')
            else:
                with self._lock:
                    if gen != self._generation:
                        return
                    self.robot.handshake_ok(reply.map_ids, reply.expected_hash)
                    self._handshake = 'ok'
                    self._last_error = ''
                    client = self._factory(self.robot.cfg.robot_id, self.on_message)
                    client.connect_async(reply.mqtt_host, reply.mqtt_port, keepalive=10,
                                         clean_start=True)
                    client.loop_start()
                    self._client = client
                return
            self._stop.wait(self._retry)

    def _error(self, message):
        with self._lock:
            self._last_error = f'{now_iso()} {message}'

    # -- outbound -----------------------------------------------------------------------

    def _usable(self):
        """The client, when connected and not cut off by the network-lost fault."""
        with self._lock:
            client = self._client
            down = self._net_down
        if client is None or down or not client.is_connected():
            return None
        return client

    def publish_status(self):
        client = self._usable()
        if client is not None:
            client.publish(status_topic(self.robot.cfg.robot_id),
                           json.dumps(self.robot.status(time.time())), qos=0)

    def _reply(self, request_id, success, message, **extra):
        client = self._usable()
        if client is None:
            return
        props = Properties(PacketTypes.PUBLISH)
        props.CorrelationData = request_id.encode()
        client.publish(reply_topic(self.robot.cfg.robot_id),
                       reply_payload(request_id, success, message, **extra), qos=1,
                       properties=props)

    # -- the mission executor's side ------------------------------------------------------

    def _new_mission(self):
        return MissionExecutor(Body(self.robot, self.in_view), self, Store(self.cfg.missions_dir),
                               self.robot.cfg.skills)

    def online(self):
        return self._usable() is not None

    def report(self, data):
        client = self._usable()
        if client is not None:
            client.publish(mission_topic(self.robot.cfg.robot_id), json.dumps(data), qos=1)

    def upload(self, mission_id, key, folder, at, pose):
        out = Future()

        def send():
            out.set_result(self._send_photos(mission_id, key, folder, at, pose))
        self._pool.submit(send)
        return out

    def _send_photos(self, mission_id, key, folder, at, pose):
        frames = [(p.stem, 'jpeg', p.read_bytes()) for p in sorted(folder.glob('*.jpg'))]
        if not frames:
            return 'refused'
        if not self.online():
            return 'retry'
        url = f'http://{self.cfg.c2_ip}:{self.cfg.c2_port}' \
              f'/api/fleet/missions/{mission_id}/photos/{key}'
        return upload_result(self._post, url, frames, at, pose, time.time(),
                             MISSION_UPLOAD_TIMEOUT_SEC)

    def tick(self):
        self.mission.tick()

    def anomaly(self, kind):
        """What the robot's video analytics does on a detection."""
        if not self.robot.sees(kind):
            return False, f'video analytics is not looking for {kind}'
        now, camera = time.time(), next(iter(self.robot.cfg.cameras), 'video analytics')
        with tempfile.NamedTemporaryFile(suffix='.jpg', delete=False) as f:
            f.write(live_jpeg(self.robot.status(now), camera, 0, now, kind))
        self._sight = (kind, now)
        self.mission.anomaly({'id': uuid.uuid4().hex, 'kind': kind, 'score': 0.9,
                              'at': time.time(), 'image': f.name})
        return True, f'{kind} detected'

    def in_view(self):
        """The anomaly the camera shows: for a while, or until an operator has dealt with it."""
        kind, at = self._sight
        if kind is None or time.time() - at < SIGHT_SEC:
            return kind
        m = self.mission.view()
        if m and (m['need'] or {}).get('kind') == 'anomaly':
            return kind
        self._sight = (None, 0.0)
        return None

    # -- commands -----------------------------------------------------------------------

    def on_message(self, topic, payload):
        try:
            cmd = parse_command(topic, payload, self.robot.cfg.robot_id)
        except ValueError as exc:
            request_id = self._request_id_of(payload)
            if request_id:
                self._reply(request_id, False, f'bad command: {exc}')
            return
        if self._seen.seen(cmd.request_id):
            return
        if cmd.kind == 'mission_ack':
            self.mission.ack(cmd.args['mission_id'], cmd.args['seq'])
            return
        self._pool.submit(self._run, cmd)

    @staticmethod
    def _request_id_of(payload):
        try:
            rid = json.loads(payload).get('request_id')
        except (ValueError, AttributeError, UnicodeDecodeError):
            return None
        return rid if isinstance(rid, str) and 0 < len(rid) <= 64 else None

    def _run(self, cmd):
        extra = {}
        try:
            if self.robot.status(0.0)['c2_status'] != 'connected':
                ok, message = False, 'not connected to C2'
            elif cmd.kind == 'photos':
                ok, message, extra = self._photos(cmd.args)
            else:
                ok, message = self._call(cmd.kind, cmd.args)
        except Exception as exc:  # noqa: BLE001  any failure still answers C2
            ok, message = False, f'{cmd.kind} failed: {exc}'
        self._reply(cmd.request_id, ok, message, **extra)
        self._log.append({'at': now_iso(), 'kind': cmd.kind, 'request_id': cmd.request_id,
                          'ok': ok, 'message': message})

    def _call(self, kind, args):
        r = self.robot
        if kind == 'relocalize':
            fut = r.relocalize(args['map_id'], args['x'], args['y'], args['yaw'])
            try:
                return fut.result(timeout=RELOCALIZE_WAIT_SEC)
            except FutureTimeout:
                return False, 'no answer from /relocalize'
        if kind == 'navplan':
            return drive(self.mission, r, args)
        if kind == 'mission':
            return self.mission.command(args.pop('op'), args).result(MISSION_WAIT_SEC)
        if kind == 'pause':
            return r.pause(args['paused'])
        if kind == 'station_release':
            return r.station_release()
        return r.cancel()

    def _photos(self, args):
        cameras = self.robot.cfg.cameras
        if not cameras:
            return False, 'this robot has no cameras', {'count': 0}
        now = time.time()
        frames = [(cam, 'jpeg', jpeg) for cam, jpeg in camera_jpegs(
            self.robot.status(now), cameras, now, self.in_view())]
        url = f'http://{self.cfg.c2_ip}:{self.cfg.c2_port}{args["upload_path"]}'
        try:
            self._post(url, photo_body(frames), UPLOAD_TIMEOUT_SEC)
        except (C2Refused, OSError, ValueError) as exc:
            return False, f'photo upload failed: {exc}', {'count': 0}
        n = len(frames)
        return True, f'{n} photo{"s" if n != 1 else ""} saved', {'count': n}

    # -- connection faults --------------------------------------------------------------

    def network_lost(self):
        """Stop talking (no pings): the broker sends the will after its keepalive timeout."""
        with self._lock:
            client = self._client
            self._net_down = True
        if client is not None:
            client.loop_stop()

    def recover(self):
        with self._lock:
            client = self._client
            was_down, self._net_down = self._net_down, False
        # Only after network lost: reconnecting a live link would flap it in C2
        if client is None or not was_down:
            return
        try:
            client.reconnect()
        except OSError as exc:
            self._error(f'MQTT reconnect failed: {exc}')
        client.loop_start()

    def stack_restart(self):
        """Process dies (will fires at once), state resets, a new handshake follows."""
        with self._lock:
            client, self._client = self._client, None
            self._net_down = False
        if client is not None:
            client.drop()
        self.robot.boot()
        self.mission = self._new_mission()
        self.start()

    def shutdown(self):
        """Clean stop: say offline, then disconnect (a clean disconnect sends no will)."""
        self._stop.set()
        with self._lock:
            client, self._client = self._client, None
            down = self._net_down
        if client is not None:
            if client.is_connected() and not down:
                client.publish(connection_topic(self.robot.cfg.robot_id),
                               json.dumps({'state': 'offline'}), qos=1,
                               retain=True).wait_for_publish(timeout=1.0)
            client.disconnect()
            client.loop_stop()
        self._pool.shutdown(wait=False, cancel_futures=True)

    # -- view ---------------------------------------------------------------------------

    def _mission_view(self):
        m = self.mission.view()
        if m is None:
            return None
        return {'label': m['label'], 'state': m['state'], 'done': m['done'],
                'step': step_name(find(m['blocks'], m['at'])),
                'note': m['waiting'] or m['message'], 'unsent': len(m['events']),
                'photos': len(m['uploads'])}

    def view(self):
        mission = self._mission_view()
        with self._lock:
            client = self._client
            if self._net_down:
                mqtt_state = 'network lost'
            elif client is not None and client.is_connected():
                mqtt_state = 'connected'
            elif client is not None:
                mqtt_state = 'connecting'
            else:
                mqtt_state = 'not started'
            return {'handshake': self._handshake, 'mqtt': mqtt_state, 'mission': mission,
                    'last_error': self._last_error, 'log': list(self._log),
                    'c2': f'{self.cfg.c2_ip}:{self.cfg.c2_port}'}
