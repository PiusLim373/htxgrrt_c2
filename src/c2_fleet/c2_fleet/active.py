"""The active graph (one per C2): its maps go to every robot at handshake.

c2_ui writes it (settings {_id: 'active_graph', graph_id}) and the graphs; c2_fleet only reads.
The expected maps hash is what a robot's graph_maps_hash must equal for maps_ok.
"""

import logging
import threading
import time

from c2_fleet.maps import maps_hash

log = logging.getLogger('c2_fleet')

NONE = {'graph_id': None, 'name': None, 'map_ids': [], 'expected_hash': ''}
# A map file of the active graph is missing: no robot can match it.
MISSING = 'missing-map-files'


class ActiveGraph:

    def __init__(self, db, maps_dir, ttl_sec=1.0, clock=time.monotonic):
        self._db = db
        self._maps_dir = maps_dir
        self._ttl = ttl_sec
        self._clock = clock
        self._lock = threading.Lock()
        self._cached = None
        self._at = None

    def current(self):
        """{graph_id, name, map_ids, expected_hash}; NONE when nothing (valid) is active."""
        with self._lock:
            now = self._clock()
            if self._cached is None or now - self._at >= self._ttl:
                self._cached = self._read()
                self._at = now
            return dict(self._cached, map_ids=list(self._cached['map_ids']))

    def _read(self):
        doc = self._db['settings'].find_one({'_id': 'active_graph'})
        graph_id = doc.get('graph_id') if doc else None
        graph = (self._db['graphs'].find_one({'_id': graph_id, 'deletedAt': None},
                                             {'name': 1, 'maps': 1})
                 if graph_id else None)
        if graph is None:
            return NONE
        map_ids = list(graph.get('maps') or [])
        try:
            expected = maps_hash(self._maps_dir, map_ids)
        except OSError as exc:
            log.warning('active graph %s: %s', graph_id, exc)
            expected = MISSING
        return {'graph_id': graph_id, 'name': graph.get('name'), 'map_ids': map_ids,
                'expected_hash': expected}
