"""POI photos: one-time upload tokens, and the store c2_ui serves them from.

    <photos_dir>/<graph_id>/<pin_id>_<camera>.<jpg|png>
    <photos_dir>/<graph_id>/index.json   {pin_id: {takenAt, snapshots: [file, ...]}}

Missions keep theirs the same way, under <mission_id>/<shot_N or incident_N>. c2_fleet is the only
writer. A new set for a pin replaces its old files.
"""

import base64
import binascii
import json
import os
import re
import secrets
import threading
from datetime import datetime, timezone
from pathlib import Path

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
ID_RE = re.compile(r'^[A-Za-z0-9_@.\-]{1,128}$')
CAMERA_RE = re.compile(r'^[A-Za-z0-9_]{1,32}$')
INDEX = 'index.json'

_store_lock = threading.Lock()


class PhotoTokens:
    """A token lets one upload from the robot's IP for one pin, within `ttl` seconds."""

    def __init__(self, ttl=30.0):
        self._ttl = ttl
        self._lock = threading.Lock()
        self._tokens = {}   # token -> (expires_at, binding)

    def issue(self, robot_id, ip, graph_id, pin_id, now):
        token = secrets.token_urlsafe(24)
        with self._lock:
            self._tokens = {k: v for k, v in self._tokens.items() if v[0] > now}
            self._tokens[token] = (now + self._ttl, {'robot_id': robot_id, 'ip': ip,
                                                     'graph_id': graph_id, 'pin_id': pin_id})
        return token

    def take(self, token, ip, now):
        """The token's binding, used up; None when unknown, expired, used or from another IP."""
        with self._lock:
            hit = self._tokens.get(token)
            if hit is None or hit[1]['ip'] != ip:
                return None
            del self._tokens[token]
        return dict(hit[1]) if hit[0] > now else None


def safe_id(value):
    return isinstance(value, str) and bool(ID_RE.match(value)) and '..' not in value


def iso(now):
    return datetime.fromtimestamp(now, timezone.utc).isoformat(timespec='milliseconds') \
        .replace('+00:00', 'Z')


def _write_atomic(path, data):
    tmp = path.with_name(f'.{path.name}.tmp')
    tmp.write_bytes(data)
    os.replace(tmp, path)


def _decode(frames, pin_id):
    """[(file name, bytes)]; ValueError on anything off."""
    if not isinstance(frames, list) or not frames:
        raise ValueError('no frames')
    out, cameras = [], set()
    for f in frames:
        if not isinstance(f, dict):
            raise ValueError('bad frame')
        camera, fmt, data = f.get('camera'), f.get('format', ''), f.get('data')
        if not isinstance(camera, str) or not CAMERA_RE.match(camera) or camera in cameras:
            raise ValueError(f'bad camera {camera!r}')
        if not isinstance(fmt, str) or not isinstance(data, str):
            raise ValueError('bad frame')
        try:
            raw = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError(f'frame from {camera} is not base64') from exc
        cameras.add(camera)
        out.append((f'{pin_id}_{camera}.{"png" if "png" in fmt.lower() else "jpg"}', raw))
    return out


def _taken_at(entry):
    try:
        return datetime.fromisoformat(entry['takenAt'].replace('Z', '+00:00')).timestamp()
    except (KeyError, TypeError, ValueError, AttributeError):
        return 0.0


def save_set(photos_dir, graph_id, pin_id, frames, now, newer_only=False):
    """Store one pin's photos, replacing its old set. The file names; ValueError when bad.
    newer_only: photos that arrive late don't replace ones taken after them."""
    if not safe_id(graph_id) or not safe_id(pin_id):
        raise ValueError('bad graph or pin id')
    files = _decode(frames, pin_id)
    folder = Path(photos_dir) / graph_id
    with _store_lock:
        folder.mkdir(parents=True, exist_ok=True)
        try:
            index = json.loads((folder / INDEX).read_text())
            if not isinstance(index, dict):
                index = {}
        except (OSError, ValueError):
            index = {}
        if newer_only and _taken_at(index.get(pin_id)) > now:
            return []
        old = (index.get(pin_id) or {}).get('snapshots') or []
        names = [name for name, _ in files]
        for name, raw in files:
            _write_atomic(folder / name, raw)
        for name in old:
            if isinstance(name, str) and name not in names and safe_id(name):
                (folder / name).unlink(missing_ok=True)
        index[pin_id] = {'takenAt': iso(now), 'snapshots': names}
        _write_atomic(folder / INDEX, json.dumps(index, indent=1).encode())
    return names
