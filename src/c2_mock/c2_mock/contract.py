"""The C2 robot contract without ROS: ported from goaway's htxgrrt_robot_agent (c2_link, commands).

    htxgrrt/v1/<robot_id>/cmd/<kind>   {"request_id", ...args}   (C2 -> robot)
    htxgrrt/v1/<robot_id>/reply        {"request_id", "success", "message", ...}
    htxgrrt/v1/<robot_id>/mission      what its mission is at, until C2 confirms it
"""

import base64
from collections import OrderedDict
from dataclasses import dataclass
import json
import math
import re
import urllib.error
import urllib.request

TOPIC_PREFIX = 'htxgrrt/v1'


def handshake_url(ip, port):
    return f'http://{ip}:{port}/api/fleet/handshake'


def handshake_body(robot_id, robot_info, graph_maps_hash, ui_port, rosbridge_port, cameras=(),
                   skills=()):
    return {'robot_id': robot_id, 'robot_info': robot_info, 'graph_maps_hash': graph_maps_hash,
            'ui_port': ui_port, 'rosbridge_port': rosbridge_port, 'cameras': sorted(cameras),
            'skills': sorted(skills)}


@dataclass
class HandshakeReply:
    map_ids: list
    expected_hash: str
    base_url: str
    mqtt_host: str
    mqtt_port: int


def parse_handshake_reply(data):
    """Parse C2's JSON reply into a HandshakeReply; ValueError names the bad field."""
    if not isinstance(data, dict):
        raise ValueError('reply is not a JSON object')
    map_ids = data.get('map_ids')
    if not isinstance(map_ids, list) or not all(isinstance(m, str) for m in map_ids):
        raise ValueError('map_ids must be a list of strings')
    expected_hash = data.get('expected_hash')
    if not isinstance(expected_hash, str):
        raise ValueError('expected_hash must be a string')
    base_url = data.get('base_url')
    if not isinstance(base_url, str) or not base_url:
        raise ValueError('base_url missing')
    mqtt = data.get('mqtt')
    if (not isinstance(mqtt, dict) or not isinstance(mqtt.get('host'), str) or not mqtt['host']
            or not isinstance(mqtt.get('port'), int)):
        raise ValueError('mqtt must be {host, port}')
    return HandshakeReply(map_ids, expected_hash, base_url, mqtt['host'], mqtt['port'])


class C2Refused(Exception):
    """C2 answered 4xx (e.g. robot not registered); str() is C2's reason."""

    def __init__(self, reason='', code=None):
        super().__init__(reason)
        self.code = code


def post_json(url, body, timeout):
    """
    POST body as JSON and return the JSON reply.

    Raises C2Refused (4xx, with C2's detail), OSError (network, 5xx) or ValueError (bad JSON).
    """
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method='POST',
                                 headers={'Content-Type': 'application/json'})
    try:
        # C2 address from bootup.env
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310
            return json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        if not 400 <= exc.code < 500:
            raise
        try:
            detail = json.loads(exc.read()).get('detail')
        except (ValueError, AttributeError):
            detail = None
        reason = detail if isinstance(detail, str) and detail else f'HTTP {exc.code}'
        raise C2Refused(reason, exc.code) from exc


def status_topic(robot_id):
    return f'{TOPIC_PREFIX}/{robot_id}/status'


def connection_topic(robot_id):
    return f'{TOPIC_PREFIX}/{robot_id}/connection'


def command_topic(robot_id):
    return f'{TOPIC_PREFIX}/{robot_id}/cmd/+'


def reply_topic(robot_id):
    return f'{TOPIC_PREFIX}/{robot_id}/reply'


def mission_topic(robot_id):
    return f'{TOPIC_PREFIX}/{robot_id}/mission'


KINDS = ('relocalize', 'navplan', 'pause', 'cancel', 'photos', 'station_release', 'mission',
         'mission_ack')
MISSION_OPS = ('start', 'have', 'pause', 'resume', 'cancel', 'leg_over')
RETRY_CODES = (403, 408, 429)   # 403: C2 has not accepted the robot's new address yet
REQUEST_ID_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')
PHOTO_PATH_PREFIX = '/api/fleet/photos/'


@dataclass
class Command:
    kind: str
    request_id: str
    args: dict


def _number(args, key):
    v = args.get(key)
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError(f'{key} must be a finite number')


def _check_args(kind, args):
    if kind == 'relocalize':
        if not isinstance(args.get('map_id'), str) or not args['map_id']:
            raise ValueError('map_id must be a non-empty string')
        for key in ('x', 'y', 'yaw'):
            _number(args, key)
    elif kind == 'navplan':
        nid = args.get('navplan_id')
        if isinstance(nid, bool) or not isinstance(nid, int) or nid <= 0:
            raise ValueError('navplan_id must be a positive integer')
        wps = args.get('waypoints')
        if not isinstance(wps, list) or not wps or not all(isinstance(w, dict) for w in wps):
            raise ValueError('waypoints must be a non-empty list of objects')
        if not isinstance(args.get('end_action', ''), str):
            raise ValueError('end_action must be a string')
        leg = args.get('mission')
        if leg is not None and not (
                isinstance(leg, dict) and isinstance(leg.get('mission_id'), str)
                and isinstance(leg.get('visit'), int) and isinstance(leg.get('last'), bool)):
            raise ValueError('mission must be {mission_id, visit, last}')
    elif kind == 'pause':
        if not isinstance(args.get('paused'), bool):
            raise ValueError('paused must be true or false')
    elif kind in ('mission', 'mission_ack'):
        if not isinstance(args.get('mission_id'), str) or not args['mission_id']:
            raise ValueError('mission_id must be a non-empty string')
        if kind == 'mission_ack':
            _number(args, 'seq')
        elif args.get('op') not in MISSION_OPS:
            raise ValueError(f'op must be one of {MISSION_OPS}')
    elif kind == 'photos':
        path = args.get('upload_path')
        if not isinstance(path, str) or not path.startswith(PHOTO_PATH_PREFIX):
            raise ValueError(f'upload_path must start with {PHOTO_PATH_PREFIX}')


def parse_command(topic, payload, robot_id):
    """One command message as a Command; ValueError says what is wrong."""
    parts = topic.split('/')
    if len(parts) != 5 or '/'.join(parts[:2]) != TOPIC_PREFIX or parts[3] != 'cmd':
        raise ValueError(f'not a command topic: {topic}')
    if parts[2] != robot_id:
        raise ValueError(f'command for robot {parts[2]}, not {robot_id}')
    kind = parts[4]
    if kind not in KINDS:
        raise ValueError(f'unknown command kind {kind!r}')
    try:
        data = json.loads(payload)
    except (ValueError, UnicodeDecodeError) as exc:
        raise ValueError('payload is not JSON') from exc
    if not isinstance(data, dict):
        raise ValueError('payload is not a JSON object')
    request_id = data.pop('request_id', None)
    if not isinstance(request_id, str) or not REQUEST_ID_RE.match(request_id):
        raise ValueError('request_id missing or bad')
    _check_args(kind, data)
    return Command(kind, request_id, data)


def reply_payload(request_id, success, message, **extra):
    return json.dumps({'request_id': request_id, 'success': bool(success),
                       'message': str(message), **extra}).encode()


class SeenIds:
    """Request ids already handled, so a redelivered command runs once."""

    def __init__(self, maxlen=64):
        self._ids = OrderedDict()
        self._maxlen = maxlen

    def seen(self, request_id):
        if request_id in self._ids:
            return True
        self._ids[request_id] = None
        while len(self._ids) > self._maxlen:
            self._ids.popitem(last=False)
        return False


def photo_body(frames):
    """Build the JSON upload body for (camera key, format, bytes) frames."""
    return {'frames': [{'camera': key, 'format': fmt, 'data': base64.b64encode(data).decode()}
                       for key, fmt, data in frames]}


def upload_result(post, url, frames, at, pose, now, timeout):
    """Send one photo set of a mission: 'saved', 'refused' (never again) or 'retry'."""
    try:
        post(url, {**photo_body(frames), 'at': at, 'pose': pose, 'sent_at': now}, timeout)
    except C2Refused as exc:
        return 'retry' if exc.code in RETRY_CODES else 'refused'
    except (OSError, ValueError):
        return 'retry'
    return 'saved'
