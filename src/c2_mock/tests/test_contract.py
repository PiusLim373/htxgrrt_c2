"""Ported from goaway's htxgrrt_robot_agent tests (the ROS-free cases)."""

import base64
import json

from c2_mock.contract import (
    C2Refused, command_topic, connection_topic, handshake_body, handshake_url, KINDS, parse_command,
    parse_handshake_reply, photo_body, reply_payload, reply_topic, SeenIds, status_topic,
    upload_result)
import pytest

REPLY = {'map_ids': [], 'expected_hash': '', 'base_url': 'http://h:3010/api/c2maps',
         'mqtt': {'host': 'h', 'port': 1883}}
ROBOT = 'go2_01'

def test_url():
    assert handshake_url('10.0.0.2', 3010) == 'http://10.0.0.2:3010/api/fleet/handshake'


def test_body():
    info = {'type': 'quadruped', 'make': 'unitree_robotics', 'model': 'go2'}
    assert handshake_body('go2_01', info, 'abc', 3001, 9090) == {
        'robot_id': 'go2_01', 'robot_info': info, 'graph_maps_hash': 'abc',
        'ui_port': 3001, 'rosbridge_port': 9090, 'cameras': [], 'skills': []}


def test_handshake_body_lists_skills():
    assert handshake_body('go2_01', {}, '', 3001, 9090, skills=('va', 'sound'))['skills'] == \
        ['sound', 'va']


def test_handshake_body_lists_cameras():
    body = handshake_body('go2_01', {}, '', 3001, 9090, cameras=('wrist', 'front'))
    assert body['cameras'] == ['front', 'wrist']


def test_parse_reply():
    r = parse_handshake_reply(REPLY)
    assert (r.mqtt_host, r.mqtt_port, r.map_ids, r.expected_hash) == ('h', 1883, [], '')
    assert r.base_url == 'http://h:3010/api/c2maps'


def test_parse_reply_missing_mqtt():
    with pytest.raises(ValueError, match='mqtt'):
        parse_handshake_reply({k: v for k, v in REPLY.items() if k != 'mqtt'})


def test_parse_reply_bad_map_ids():
    with pytest.raises(ValueError, match='map_ids'):
        parse_handshake_reply({**REPLY, 'map_ids': 'x'})


def test_parse_reply_not_object():
    with pytest.raises(ValueError):
        parse_handshake_reply([])


def test_topics():
    assert status_topic('go2_01') == 'htxgrrt/v1/go2_01/status'
    assert connection_topic('go2_01') == 'htxgrrt/v1/go2_01/connection'
    assert command_topic('go2_01') == 'htxgrrt/v1/go2_01/cmd/+'
    assert reply_topic('go2_01') == 'htxgrrt/v1/go2_01/reply'


def serve_once(code, body):
    """Serve one POST with (code, body) on a free local port; return its URL."""
    import http.server
    import threading

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            self.rfile.read(int(self.headers.get('Content-Length', 0)))
            data = json.dumps(body).encode()
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_args):
            pass

    server = http.server.HTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.handle_request, daemon=True).start()
    return f'http://127.0.0.1:{server.server_address[1]}/api/fleet/handshake'


def test_post_json_raises_c2_refused_with_detail():
    from c2_mock.contract import C2Refused, post_json
    url = serve_once(403, {'detail': 'not registered in C2'})
    with pytest.raises(C2Refused, match='^not registered in C2$'):
        post_json(url, {}, timeout=2.0)


def test_post_json_server_error_stays_oserror():
    from c2_mock.contract import post_json
    url = serve_once(500, {'detail': 'boom'})
    with pytest.raises(OSError):
        post_json(url, {}, timeout=2.0)


def topic(kind, robot=ROBOT):
    return f'htxgrrt/v1/{robot}/cmd/{kind}'


def payload(**args):
    return json.dumps({'request_id': 'abc123', **args}).encode()


WAYPOINT = {'id': 1, 'name': 'POI1', 'map_id': 'm1', 'type': 'poi',
            'pose': {'position': {'x': 1.0, 'y': 2.0, 'z': 0.0},
                     'orientation': {'x': 0.0, 'y': 0.0, 'z': 0.0, 'w': 1.0}}}

VALID = {
    'relocalize': {'map_id': 'm1', 'x': 1.0, 'y': -2, 'yaw': 0.5},
    'navplan': {'navplan_id': 1796731883011, 'waypoints': [WAYPOINT], 'end_action': 'station'},
    'pause': {'paused': True},
    'cancel': {},
    'photos': {'upload_path': '/api/fleet/photos/tok_1'},
    'station_release': {},
    'mission': {'op': 'pause', 'mission_id': 'm_1'},
    'mission_ack': {'mission_id': 'm_1', 'seq': 3},
}


def test_kinds():
    assert KINDS == ('relocalize', 'navplan', 'pause', 'cancel', 'photos', 'station_release',
                     'mission', 'mission_ack')


@pytest.mark.parametrize('kind', KINDS)
def test_parse_command_kinds(kind):
    cmd = parse_command(topic(kind), payload(**VALID[kind]), ROBOT)
    assert (cmd.kind, cmd.request_id, cmd.args) == (kind, 'abc123', VALID[kind])


@pytest.mark.parametrize('t, body, match', [
    (topic('pause', 'other'), payload(paused=True), 'robot'),
    (topic('jump'), payload(), 'kind'),
    (topic('pause'), b'not json', 'JSON'),
    (topic('pause'), b'[1]', 'object'),
    (topic('pause'), json.dumps({'paused': True}).encode(), 'request_id'),
    (topic('pause'), payload(paused='yes'), 'paused'),
    (topic('pause'), payload(), 'paused'),
    (topic('navplan'), payload(navplan_id='1', waypoints=[WAYPOINT]), 'navplan_id'),
    (topic('navplan'), payload(navplan_id=True, waypoints=[WAYPOINT]), 'navplan_id'),
    (topic('navplan'), payload(navplan_id=5, waypoints=[]), 'waypoints'),
    (topic('navplan'), payload(navplan_id=5, waypoints=[WAYPOINT], end_action=3), 'end_action'),
    (topic('relocalize'), payload(map_id='', x=0, y=0, yaw=0), 'map_id'),
    (topic('relocalize'), payload(map_id='m', x='1', y=0, yaw=0), 'x'),
    (topic('relocalize'), payload(map_id='m', x=float('nan'), y=0, yaw=0), 'x'),
    (topic('photos'), payload(upload_path='http://evil/x'), 'upload_path'),
    (topic('navplan'), payload(navplan_id=5, waypoints=[WAYPOINT], mission={'visit': 1}),
     'mission must'),
    (topic('mission'), payload(op='leg', mission_id='m_1'), 'op must'),
    (topic('mission'), payload(op='pause'), 'mission_id'),
    (topic('mission_ack'), payload(mission_id='m_1', seq='3'), 'seq'),
    ('htxgrrt/v1/go2_01/status', payload(), 'topic'),
])
def test_parse_command_rejects(t, body, match):
    with pytest.raises(ValueError, match=match):
        parse_command(t, body, ROBOT)


def test_reply_payload():
    assert json.loads(reply_payload('r1', True, 'ok', count=2)) == {
        'request_id': 'r1', 'success': True, 'message': 'ok', 'count': 2}


def test_seen_ids_drops_repeats_and_forgets_oldest():
    seen = SeenIds(maxlen=64)
    assert not seen.seen('id0')
    assert seen.seen('id0')
    for k in range(1, 65):
        assert not seen.seen(f'id{k}')
    assert not seen.seen('id0')


def test_photo_body():
    body = photo_body([('front', 'jpeg', b'\xff\xd8abc')])
    assert body == {'frames': [{'camera': 'front', 'format': 'jpeg',
                                'data': base64.b64encode(b'\xff\xd8abc').decode()}]}


@pytest.mark.parametrize('answer, how', [
    ({'saved': []}, 'saved'), (OSError('down'), 'retry'), (ValueError('bad json'), 'retry'),
    (C2Refused('gone', 404), 'refused'), (C2Refused('ip', 403), 'retry'),
    (C2Refused('busy', 429), 'retry')])
def test_upload_result(answer, how):
    sent = []

    def post(url, body, _timeout):
        sent.append((url, body))
        if isinstance(answer, Exception):
            raise answer
        return answer
    assert upload_result(post, 'u', [('front', 'jpeg', b'x')], 5.0, None, 9.0, 60) == how
    assert sent[0][1]['at'] == 5.0 and sent[0][1]['sent_at'] == 9.0
