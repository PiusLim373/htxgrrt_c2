"""The C2 side of graph_maps_hash (same formula as the robot's map_manager/map_store.py)."""

import hashlib
import os


def file_sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def maps_hash(folder, map_ids):
    """sha256 of the sorted '<map_id>:<sha256 png>:<sha256 yaml>\\n' lines; '' for no maps."""
    lines = [f'{i}:{file_sha256(os.path.join(folder, i + ".png"))}:'
             f'{file_sha256(os.path.join(folder, i + ".yaml"))}\n' for i in sorted(map_ids)]
    if not lines:
        return ''
    return hashlib.sha256(''.join(lines).encode()).hexdigest()
