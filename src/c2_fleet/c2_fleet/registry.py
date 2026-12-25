"""The robot fleet: registered robots (Mongo) with their latest status (memory), and pending
callers (memory only).

A robot picks its C2 (C2_IP on the robot) and calls /handshake while initializing. C2 accepts
only a registered robot_id from its registered IP. Any other call is refused and kept for
PENDING_TTL_SEC as pending, so Settings can add it while it is calling.

Called from the MQTT thread and the event loop, hence the lock.
"""

import threading

PENDING_TTL_SEC = 10.0
MOVED_TTL_SEC = 90.0       # photo uploads, which show a new IP too, are up to a minute apart
NOT_REGISTERED = 'not registered in C2'
STORED = ('robot_info', 'ip', 'ui_port', 'rosbridge_port', 'added_at', 'handshake_at',
          'graph_id', 'graph_name', 'cameras', 'skills')


class RobotRegistry:

    def __init__(self, collection=None, stale_sec=3.0, expected_hash=None):
        """expected_hash: callable giving the active graph's maps hash (for maps_ok), or None."""
        self._col = collection
        self._stale = stale_sec
        self._expected_hash = expected_hash
        self._lock = threading.Lock()
        self._robots = {}
        self._pending = {}   # ip -> caller
        self._status_cbs = []
        self._connection_cbs = []

    def set_expected_hash(self, fn):
        self._expected_hash = fn

    def set_listeners(self, status=None, connection=None):
        """status(robot_id, status, now) and connection(robot_id, state), called after each update.
        Replaces the listeners; add_listeners adds more."""
        self._status_cbs = [status] if status else []
        self._connection_cbs = [connection] if connection else []

    def add_listeners(self, status=None, connection=None):
        if status:
            self._status_cbs.append(status)
        if connection:
            self._connection_cbs.append(connection)

    # -- fleet ---------------------------------------------------------------

    def load(self):
        """Registered robots from Mongo. Docs without an ip predate registration: ignored."""
        if self._col is None:
            return
        with self._lock:
            for doc in self._col.find():
                if not doc.get('ip'):
                    continue
                e = self._new_entry(doc['_id'])
                e.update({k: doc.get(k, e[k]) for k in STORED})
                self._robots[doc['_id']] = e

    def check(self, robot_id, ip, robot_info, ui_port, rosbridge_port, now, cameras=()):
        """(True, '') for a registered robot at its IP; else (False, reason) and kept pending."""
        with self._lock:
            e = self._robots.get(robot_id)
            if e is not None and e['ip'] == ip:
                return True, ''
            owner = next((r for r in self._robots.values() if r['ip'] == ip), None)
            if e is not None:
                kind, reason = 'ip_changed', f'{robot_id} is registered at {e["ip"]}, not {ip}'
            elif owner is not None:
                kind, reason = 'id_conflict', f'{ip} belongs to {owner["robot_id"]}'
            else:
                kind, reason = 'new', NOT_REGISTERED
            self._pending[ip] = {'ip': ip, 'robot_id': robot_id, 'robot_info': robot_info,
                                 'ui_port': ui_port, 'rosbridge_port': rosbridge_port,
                                 'cameras': list(cameras), 'last_seen': now, 'kind': kind,
                                 'reason': reason}
            return False, reason

    def moved(self, robot_id, ip, now):
        """A registered robot sent photos from another IP: offer that one, like a handshake would."""
        with self._lock:
            e = self._robots.get(robot_id)
            info = e and (e['robot_info'], e['ui_port'], e['rosbridge_port'], now, e['cameras'])
        if info and ip and not self.check(robot_id, ip, *info)[0]:
            with self._lock:
                self._pending[ip]['moved'] = True

    def pending(self, now, ip=None):
        with self._lock:
            self._prune(now)
            return [dict(p) for k, p in sorted(self._pending.items()) if ip is None or k == ip]

    def add(self, ip, now):
        """Register the robot calling from ip. LookupError: nobody new calling from it."""
        with self._lock:
            self._prune(now)
            p = self._pending.get(ip)
            if p is None or p['kind'] != 'new':
                raise LookupError(f'no unregistered robot is calling from {ip}')
            if p['robot_id'] in self._robots:
                raise ValueError(f'{p["robot_id"]} is already registered')
            e = self._new_entry(p['robot_id'])
            e.update(robot_info=p['robot_info'], ip=ip, ui_port=p['ui_port'],
                     rosbridge_port=p['rosbridge_port'], cameras=p['cameras'], added_at=now)
            self._robots[e['robot_id']] = e
            del self._pending[ip]
            self._save(e)
            return self._view(e, now, self._hash())

    def accept_ip(self, robot_id, now):
        """Move a registered robot to the new IP it is calling from. LookupError: no such call."""
        with self._lock:
            self._prune(now)
            p = next((p for p in self._pending.values()
                      if p['kind'] == 'ip_changed' and p['robot_id'] == robot_id), None)
            e = self._robots.get(robot_id)
            if p is None or e is None:
                raise LookupError(f'{robot_id} is not calling from a new IP')
            e.update(robot_info=p['robot_info'], ip=p['ip'], ui_port=p['ui_port'],
                     rosbridge_port=p['rosbridge_port'], cameras=p['cameras'])
            del self._pending[p['ip']]
            self._save(e)
            return self._view(e, now, self._hash())

    def remove(self, robot_id):
        with self._lock:
            gone = self._robots.pop(robot_id, None) is not None
        if gone and self._col is not None:
            self._col.delete_one({'_id': robot_id})
        return gone

    # -- a registered robot's handshake and status ---------------------------

    def handshake(self, robot_id, robot_info, ip, ui_port, rosbridge_port, now,
                  graph_id=None, graph_name=None, cameras=(), skills=()):
        with self._lock:
            e = self._robots[robot_id]
            e.update(robot_info=robot_info, ip=ip, ui_port=ui_port, rosbridge_port=rosbridge_port,
                     handshake_at=now, graph_id=graph_id, graph_name=graph_name,
                     cameras=list(cameras), skills=list(skills))
            self._save(e)

    def on_status(self, robot_id, status, now):
        with self._lock:
            e = self._robots.get(robot_id)
            if e is not None:
                e['status'] = status
                e['status_at'] = now
        if e is not None:
            for cb in self._status_cbs:
                cb(robot_id, status, now)

    def on_connection(self, robot_id, state):
        with self._lock:
            e = self._robots.get(robot_id)
            if e is not None:
                e['connection'] = state
        if e is not None:
            for cb in self._connection_cbs:
                cb(robot_id, state)

    def get(self, robot_id, now):
        expected = self._hash()
        with self._lock:
            e = self._robots.get(robot_id)
            return self._view(e, now, expected) if e else None

    def snapshot(self, now):
        expected = self._hash()
        with self._lock:
            return [self._view(self._robots[k], now, expected) for k in sorted(self._robots)]

    # -- helpers ---------------------------------------------------------------

    def _hash(self):
        return self._expected_hash() if self._expected_hash else None

    def _prune(self, now):
        for ip in [ip for ip, p in self._pending.items() 
                   if now - p['last_seen'] > (MOVED_TTL_SEC if p.get('moved') else PENDING_TTL_SEC)]:
            del self._pending[ip]

    def _save(self, e):
        if self._col is not None:
            self._col.update_one({'_id': e['robot_id']}, {'$set': {k: e[k] for k in STORED}},
                                 upsert=True)

    @staticmethod
    def _new_entry(robot_id):
        return {'robot_id': robot_id, 'robot_info': {}, 'ip': None, 'ui_port': None,
                'rosbridge_port': None, 'added_at': None, 'handshake_at': None,
                'graph_id': None, 'graph_name': None, 'cameras': [], 'skills': [], 'status': None,
                'status_at': None,
                'connection': None}

    def _view(self, e, now, expected):
        age = None if e['status_at'] is None else max(0.0, now - e['status_at'])
        ip = e['ip']
        status = e['status']
        maps_ok = None
        if expected is not None and isinstance(status, dict):
            maps_ok = status.get('graph_maps_hash', '') == expected
        return {
            'robot_id': e['robot_id'],
            'robot_info': e['robot_info'],
            'ip': ip,
            'ui_port': e['ui_port'],
            'rosbridge_port': e['rosbridge_port'],
            'ui_url': f'http://{ip}:{e["ui_port"]}' if ip and e['ui_port'] else None,
            'rosbridge_url': f'ws://{ip}:{e["rosbridge_port"]}' if ip and e['rosbridge_port'] else None,
            'added_at': e['added_at'],
            'handshake_at': e['handshake_at'],
            'graph_id': e['graph_id'],
            'graph_name': e['graph_name'],
            'cameras': list(e['cameras'] or []),
            'skills': list(e['skills'] or []),
            'online': age is not None and age < self._stale,
            'status_age': age,
            'connection': e['connection'],
            'status': status,
            'maps_ok': maps_ok,
        }
