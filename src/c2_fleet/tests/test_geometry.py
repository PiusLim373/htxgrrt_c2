import os

import numpy as np
from PIL import Image

from c2_fleet.geometry import clearance_from_free, free_from_png, line_is_clear
from c2_fleet.graph_source import GraphSource

INFO = {'resolution': 0.05, 'origin': {'x': 0.0, 'y': 0.0}, 'width': 5, 'height': 3}


def test_clearance_small_grid():
    g = clearance_from_free(np.ones((3, 5), dtype=bool))
    assert g.dtype == np.float32
    assert g[1].tolist() == [1, 2, 2, 2, 1]
    assert g[0].tolist() == [1, 1, 1, 1, 1]


def test_png_free_rule(tmp_path):
    # Free = opaque and red >= 217, as the browser's canvas read
    rgba = np.zeros((1, 6, 4), dtype=np.uint8)
    rgba[0, :, 3] = 255
    rgba[0, :, 0] = [255, 217, 216, 205, 0, 255]
    rgba[0, 5, 3] = 0
    Image.fromarray(rgba).save(tmp_path / 'm.png')
    assert free_from_png(tmp_path / 'm.png').tolist() == [[True, True, False, False, False, False]]
    Image.fromarray(np.array([[254, 100]], dtype=np.uint8)).save(tmp_path / 'g.png')
    assert free_from_png(tmp_path / 'g.png').tolist() == [[True, False]]


def test_line_is_clear_blocked_by_wall():
    free = np.ones((40, 80), dtype=bool)
    free[:, 40] = False
    grid = clearance_from_free(free)
    info = {'resolution': 0.05, 'origin': {'x': 0.0, 'y': 0.0}, 'width': 80, 'height': 40}
    assert line_is_clear({'x': 0.5, 'y': 1.0}, {'x': 1.5, 'y': 1.0}, grid, info, 0.05)
    assert not line_is_clear({'x': 0.5, 'y': 1.0}, {'x': 3.5, 'y': 1.0}, grid, info, 0.05)


def write_map(dirpath, map_id, pixels, name='lab'):
    Image.fromarray(np.array(pixels, dtype=np.uint8)).save(dirpath / f'{map_id}.png')
    (dirpath / f'{map_id}.yaml').write_text(
        f'image: {map_id}.png\nresolution: 0.05\norigin: [1.5, -2.0, 0]\nmap_id: {map_id}\n'
        f"name: '{name}'\n")


MAP = '11111111-1111-4111-8111-111111111111'


def test_graph_source_info_and_label(tmp_path):
    write_map(tmp_path, MAP, [[254] * 4] * 3)
    src = GraphSource(None, str(tmp_path))
    assert src.info(MAP) == {'map_id': MAP, 'name': 'lab', 'resolution': 0.05,
                             'origin': {'x': 1.5, 'y': -2.0}, 'width': 4, 'height': 3}
    assert src.map_label(MAP) == 'lab'
    assert src.map_label('22222222-0000') == '22222222 (missing)'
    assert src.grid_for('nope') is None


def test_grid_cache_reloads_on_png_change(tmp_path):
    write_map(tmp_path, MAP, [[254] * 4] * 3)
    src = GraphSource(None, str(tmp_path))
    first = src.grid_for(MAP)
    assert src.grid_for(MAP) is first
    write_map(tmp_path, MAP, [[0] * 4] * 3)
    st = os.stat(tmp_path / f'{MAP}.png')
    os.utime(tmp_path / f'{MAP}.png', ns=(st.st_atime_ns, st.st_mtime_ns + 10**9))
    second = src.grid_for(MAP)
    assert second is not first
    assert float(second['grid'].max()) == 0.0
