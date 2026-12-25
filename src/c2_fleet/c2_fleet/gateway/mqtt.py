"""MQTT side of the robot link: status and connection into the registry, commands out.

    htxgrrt/v1/<robot_id>/status       RobotMainStatus as JSON (QoS 0, 5 Hz)
    htxgrrt/v1/<robot_id>/connection   {"state": "online" | "offline"} (retained, last will)
    htxgrrt/v1/<robot_id>/cmd/<kind>   {"request_id", ...args} (QoS 1, expires after 10 s)
    htxgrrt/v1/<robot_id>/reply        {"request_id", "success", "message", ...}
    htxgrrt/v1/<robot_id>/mission      what the robot's mission is at (QoS 1, until confirmed)

paho runs its own thread and reconnects on its own; replies reach the waiting coroutine
through its event loop.
"""

import asyncio
import json
import logging
import re
import threading
import time
import uuid

import paho.mqtt.client as mqtt
from paho.mqtt.packettypes import PacketTypes
from paho.mqtt.properties import Properties

from c2_fleet.commands import CommandTimeout, GatewayDown

log = logging.getLogger('c2_fleet.mqtt')

PREFIX = 'htxgrrt/v1'
LEAVES = ('status', 'connection', 'reply', 'mission')
COMMAND_EXPIRY_SEC = 10
ROBOT_ID_RE = re.compile(r'^[A-Za-z0-9_]{1,64}$')


def parse_topic(topic):
    """(robot_id, leaf) of a robot topic, else None."""
    parts = topic.split('/')
    if len(parts) != 4 or '/'.join(parts[:2]) != PREFIX or parts[3] not in LEAVES:
        return None
    if not ROBOT_ID_RE.match(parts[2]):
        return None
    return parts[2], parts[3]


class MqttGateway:

    def __init__(self, host, port, registry, client_id='c2_fleet'):
        self._host = host
        self._port = port
        self._registry = registry
        self._connected = False
        self._lock = threading.Lock()
        self._waiting = {}   # request_id -> future
        self.on_report = None   # (robot_id, data), called on the MQTT thread
        self._client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=client_id,
                                   protocol=mqtt.MQTTv5)
        self._client.on_connect = self._on_connect
        self._client.on_disconnect = self._on_disconnect
        self._client.on_message = lambda _c, _u, msg: self.handle(msg.topic, msg.payload, time.time())
        self._client.reconnect_delay_set(min_delay=1, max_delay=10)

    def start(self):
        self._client.connect_async(self._host, self._port, keepalive=10)
        self._client.loop_start()

    def stop(self):
        self._client.disconnect()
        self._client.loop_stop()

    def connected(self):
        return self._connected

    async def request(self, robot_id, kind, args, timeout):
        """Send one command and wait for the robot's reply dict; CommandTimeout if none."""
        if not self._connected:
            raise GatewayDown('C2 is not connected to the MQTT broker')
        request_id = uuid.uuid4().hex
        future = asyncio.get_running_loop().create_future()
        with self._lock:
            self._waiting[request_id] = future
        props = Properties(PacketTypes.PUBLISH)
        props.ResponseTopic = f'{PREFIX}/{robot_id}/reply'
        props.CorrelationData = request_id.encode()
        props.MessageExpiryInterval = COMMAND_EXPIRY_SEC
        try:
            self._client.publish(f'{PREFIX}/{robot_id}/cmd/{kind}',
                                 json.dumps({'request_id': request_id, **args}), qos=1,
                                 properties=props)
            return await asyncio.wait_for(future, timeout)
        except asyncio.TimeoutError as exc:
            raise CommandTimeout(f'no answer from {robot_id} to {kind}') from exc
        finally:
            with self._lock:
                self._waiting.pop(request_id, None)

    def publish(self, robot_id, kind, args):
        """Send a command nobody answers; lost when C2 is not connected."""
        if not self._connected:
            return
        props = Properties(PacketTypes.PUBLISH)
        props.MessageExpiryInterval = COMMAND_EXPIRY_SEC
        self._client.publish(f'{PREFIX}/{robot_id}/cmd/{kind}',
                             json.dumps({'request_id': uuid.uuid4().hex, **args}), qos=1,
                             properties=props)

    def _on_reply(self, data):
        with self._lock:
            future = self._waiting.get(data.get('request_id'))
        if future is None:
            return

        def settle():
            if not future.done():
                future.set_result(data)
        future.get_loop().call_soon_threadsafe(settle)

    def _on_connect(self, client, _userdata, _flags, reason_code, _props):
        if reason_code.is_failure:
            log.warning('MQTT connect refused: %s', reason_code)
            return
        self._connected = True
        for leaf in LEAVES:
            client.subscribe(f'{PREFIX}/+/{leaf}', qos=1)
        log.info('MQTT connected to %s:%s', self._host, self._port)

    def _on_disconnect(self, _client, _userdata, _flags, reason_code, _props):
        self._connected = False
        log.warning('MQTT disconnected: %s', reason_code)

    def handle(self, topic, payload, now):
        """One message: bad topics and payloads are logged and dropped."""
        parsed = parse_topic(topic)
        if parsed is None:
            log.warning('ignored topic %r', topic)
            return
        robot_id, leaf = parsed
        try:
            data = json.loads(payload)
        except (ValueError, UnicodeDecodeError):
            log.warning('ignored non-JSON %s from %s', leaf, robot_id)
            return
        if not isinstance(data, dict):
            log.warning('ignored non-object %s from %s', leaf, robot_id)
            return
        if leaf == 'status':
            self._registry.on_status(robot_id, data, now)
        elif leaf == 'reply':
            self._on_reply(data)
        elif leaf == 'mission':
            if self.on_report:
                self.on_report(robot_id, data)
        else:
            self._registry.on_connection(robot_id, str(data.get('state', '')))
