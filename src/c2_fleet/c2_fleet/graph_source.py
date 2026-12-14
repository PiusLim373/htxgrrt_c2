"""What the planner reads: the active graph (Mongo, read only) and C2's maps (read-only dir).

Clearance grids are built once per map image and rebuilt when the png changes (mtime, size).
"""

import os
import re
import threading

import yaml
from PIL import Image

from c2_fleet.geometry import clearance_from_free, free_from_png

MAP_ID_RE = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')


def _read_yaml(path):
    try:
        with open(path, encoding='utf-8') as f:
            data = yaml.safe_load(f)
    except (OSError, yaml.YAMLError):
        return None
    return data if isinstance(data, dict) else None


class GraphSource:

    def __init__(self, db, maps_dir):
        self._db = db
        self._dir = maps_dir
        self._lock = threading.Lock()
        self._grids = {}    # map_id -> (key, value)
        self._names = None  # (dir mtime, {map_id: name})

    # -- graph ---------------------------------------------------------------

    def active_graph(self):
        """The active graph {graph_id, name, maps, pins, links, rotations, alignments} or None."""
        doc = self._db['settings'].find_one({'_id': 'active_graph'})
        graph_id = doc.get('graph_id') if doc else None
        g = self._db['graphs'].find_one({'_id': graph_id, 'deletedAt': None}) if graph_id else None
        if not g:
            return None
        return {'graph_id': graph_id, 'name': g.get('name'), 'maps': list(g.get('maps') or []),
                'pins': list(g.get('pins') or []), 'links': list(g.get('links') or []),
                'rotations': dict(g.get('rotations') or {}),
                'alignments': dict(g.get('alignments') or {})}

    # -- maps ----------------------------------------------------------------

    def _paths(self, map_id):
        if not isinstance(map_id, str) or not MAP_ID_RE.match(map_id):
            return None
        return (os.path.join(self._dir, f'{map_id}.png'), os.path.join(self._dir, f'{map_id}.yaml'))

    def info(self, map_id):
        """{map_id, name, resolution, origin {x, y}, width, height}, or None."""
        paths = self._paths(map_id)
        if not paths or not os.path.isfile(paths[0]):
            return None
        meta = _read_yaml(paths[1])
        if not meta:
            return None
        res, origin = meta.get('resolution'), meta.get('origin')
        if not isinstance(res, (int, float)) or res <= 0 or not isinstance(origin, list) \
                or len(origin) < 2:
            return None
        try:
            with Image.open(paths[0]) as img:
                width, height = img.size
        except OSError:
            return None
        name = meta.get('name')
        return {'map_id': map_id, 'name': '' if name is None else str(name),
                'resolution': float(res), 'origin': {'x': float(origin[0]), 'y': float(origin[1])},
                'width': width, 'height': height}

    def grid_for(self, map_id):
        """{grid, info} for the planner, cached until the map's files change; None if missing."""
        paths = self._paths(map_id)
        if not paths:
            return None
        try:
            st, sy = os.stat(paths[0]), os.stat(paths[1])
        except OSError:
            return None
        key = (st.st_mtime_ns, st.st_size, sy.st_mtime_ns, sy.st_size)
        with self._lock:
            hit = self._grids.get(map_id)
            if hit and hit[0] == key:
                return hit[1]
        info = self.info(map_id)
        if not info:
            return None
        value = {'grid': clearance_from_free(free_from_png(paths[0])), 'info': info}
        with self._lock:
            self._grids[map_id] = (key, value)
        return value

    def _all_names(self):
        try:
            mtime = os.stat(self._dir).st_mtime_ns
        except OSError:
            return {}
        with self._lock:
            if self._names and self._names[0] == mtime:
                return self._names[1]
        names = {}
        for f in sorted(os.listdir(self._dir)):
            if f.endswith('.yaml') and MAP_ID_RE.match(f[:-5]):
                meta = _read_yaml(os.path.join(self._dir, f)) or {}
                names[f[:-5]] = '' if meta.get('name') is None else str(meta['name'])
        with self._lock:
            self._names = (mtime, names)
        return names

    def map_label(self, map_id):
        """A map's name, with its id start when names repeat (as the UI labels maps)."""
        names = self._all_names()
        if map_id not in names:
            return f'{map_id[:8]} (missing)' if map_id else ''
        name = names[map_id]
        dup = sum(1 for n in names.values() if n == name) > 1
        return f'{name} ({map_id[:8]})' if dup else name
