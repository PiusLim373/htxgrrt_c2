import json
import time

import paho.mqtt.client as mqtt
import pytest

from c2_fleet.gateway.mqtt import MqttGateway, parse_topic
from c2_fleet.registry import RobotRegistry

from conftest import broker_up, register


def test_parse_topic():
    assert parse_topic('htxgrrt/v1/go2_01/status') == ('go2_01', 'status')
    assert parse_topic('htxgrrt/v1/go2_01/connection') == ('go2_01', 'connection')
    assert parse_topic('htxgrrt/v2/go2_01/status') is None
    assert parse_topic('htxgrrt/v1/go2_01/other') is None
    assert parse_topic('other') is None


def test_status_payload_updates_registry():
    r = RobotRegistry()
    register(r)
    g = MqttGateway('127.0.0.1', 1883, r)
    g.handle('htxgrrt/v1/go2_01/status', json.dumps({'navigation_state': 'idle'}).encode(), now=1.0)
    assert r.get('go2_01', now=1.0)['status'] == {'navigation_state': 'idle'}


def test_bad_payload_is_ignored():
    r = RobotRegistry()
    g = MqttGateway('127.0.0.1', 1883, r)
    g.handle('htxgrrt/v1/go2_01/status', b'not json', now=1.0)
    g.handle('htxgrrt/v1/go2_01/status', b'[1, 2]', now=1.0)
    g.handle('htxgrrt/v1/../status', b'{}', now=1.0)
    assert r.get('go2_01', now=1.0) is None


def test_connection_payload():
    r = RobotRegistry()
    register(r)
    g = MqttGateway('127.0.0.1', 1883, r)
    g.handle('htxgrrt/v1/go2_01/connection', b'{"state": "offline"}', now=1.0)
    assert r.get('go2_01', now=1.0)['connection'] == 'offline'


@pytest.mark.skipif(not broker_up(), reason='c2_mosquitto not running')
def test_status_through_broker():
    r = RobotRegistry()
    register(r, 'test_bot')
    g = MqttGateway('127.0.0.1', 1883, r, client_id='test_c2_fleet')
    g.start()
    pub = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id='test_pub', protocol=mqtt.MQTTv5)
    try:
        deadline = time.monotonic() + 3.0
        while not g.connected() and time.monotonic() < deadline:
            time.sleep(0.05)
        assert g.connected()
        pub.connect('127.0.0.1', 1883)
        pub.loop_start()
        pub.publish('htxgrrt/v1/test_bot/status', json.dumps({'navigation_state': 'unlocalized'})).wait_for_publish()
        deadline = time.monotonic() + 2.0
        while (r.get('test_bot', now=time.time()) or {}).get('status') is None and time.monotonic() < deadline:
            time.sleep(0.05)
        e = r.get('test_bot', now=time.time())
        assert e and e['online'] and e['status']['navigation_state'] == 'unlocalized'
    finally:
        pub.loop_stop()
        pub.disconnect()
        g.stop()


def test_parse_reply_topic():
    assert parse_topic('htxgrrt/v1/go2_01/reply') == ('go2_01', 'reply')


@pytest.mark.skipif(not broker_up(), reason='c2_mosquitto not running')
def test_request_reply_roundtrip():
    import asyncio

    from c2_fleet.commands import CommandTimeout

    r = RobotRegistry()
    register(r, 'test_rr')
    g = MqttGateway('127.0.0.1', 1883, r, client_id='test_c2_fleet_rr')
    robot = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id='test_robot_rr',
                        protocol=mqtt.MQTTv5)
    seen = []

    def on_message(c, _u, msg):
        data = json.loads(msg.payload)
        seen.append((msg.topic, data, msg.properties.ResponseTopic,
                     msg.properties.MessageExpiryInterval))
        if data.get('paused') is True:
            c.publish('htxgrrt/v1/test_rr/reply', json.dumps(
                {'request_id': data['request_id'], 'success': True, 'message': 'paused'}), qos=1)

    robot.on_message = on_message
    robot.on_connect = lambda c, *_: c.subscribe('htxgrrt/v1/test_rr/cmd/+', qos=1)
    g.start()
    robot.connect('127.0.0.1', 1883)
    robot.loop_start()
    try:
        deadline = time.monotonic() + 3.0
        while not g.connected() and time.monotonic() < deadline:
            time.sleep(0.05)
        time.sleep(0.3)

        async def go():
            ok = await g.request('test_rr', 'pause', {'paused': True}, timeout=3)
            with pytest.raises(CommandTimeout):
                await g.request('test_rr', 'pause', {'paused': False}, timeout=0.5)
            return ok

        reply = asyncio.run(go())
        assert reply['success'] is True and reply['message'] == 'paused'
        topic, data, response_topic, expiry = seen[0]
        assert topic == 'htxgrrt/v1/test_rr/cmd/pause'
        assert response_topic == 'htxgrrt/v1/test_rr/reply' and expiry == 10
        assert data['paused'] is True and len(data['request_id']) == 32
    finally:
        robot.loop_stop()
        robot.disconnect()
        g.stop()
