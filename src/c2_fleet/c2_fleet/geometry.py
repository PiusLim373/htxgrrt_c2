"""Map geometry for the planner, ported from c2_ui src/lib/c2Graph.js (same constants and rules).

A map `info` is {map_id, name, resolution, origin: {x, y}, width, height}; a grid is the
clearance array (rows, cols) float32: cells to the nearest occupied cell or the map edge.
Points are dicts with x, y in metres.
"""

import heapq
import math

import numpy as np
from PIL import Image

CLEARANCE_M = 0.35
FREE_MIN = 217
STEP_PX = 0.5
CURVE_CELL_M = 0.05
MAX_CURVE_RATIO = 1.5
CURVE_MARGIN_M = 1.5
SQRT2 = math.sqrt(2)
INF_CELLS = np.float32(1e9)


def world_to_pixel(x, y, info):
    return ((x - info['origin']['x']) / info['resolution'],
            info['height'] - (y - info['origin']['y']) / info['resolution'])


def free_from_png(path):
    """Free cells of a map image: opaque and red >= FREE_MIN, as the browser reads it."""
    with Image.open(path) as img:
        rgba = np.asarray(img.convert('RGBA'))
    return (rgba[..., 3] > 0) & (rgba[..., 0] >= FREE_MIN)


def _scan(t):
    """d[x] = min(t[x], d[x-1] + 1) with d[-1] = 0, as one vector op."""
    xs = np.arange(t.size, dtype=np.float64)
    return np.minimum(t, xs + np.minimum(np.minimum.accumulate(t - xs), 1.0))


def _pass(d, rows):
    """One chamfer pass over `rows` (top-down or bottom-up), each row scanned left to right."""
    width = d.shape[1]
    prev = np.zeros(width)
    for y in rows:
        row = d[y].astype(np.float64)
        diag_l = np.concatenate(([0.0], prev[:-1]))
        diag_r = np.concatenate((prev[1:], [0.0]))
        t = np.minimum.reduce([row, prev + 1.0, diag_l + SQRT2, diag_r + SQRT2])
        t[row == 0] = 0.0
        out = _scan(t)
        out[row == 0] = 0.0
        d[y] = out.astype(np.float32)
        prev = d[y].astype(np.float64)


def clearance_from_free(free):
    """Two-pass chamfer (1, √2) distance in cells, outside the map counting as occupied.

    Same as c2Graph.js clearanceFromFree: the forward pass looks left and up, the backward pass
    right and down. The backward pass is the forward pass on the map flipped both ways.
    """
    d = np.where(np.asarray(free, dtype=bool), INF_CELLS, np.float32(0)).astype(np.float32)
    _pass(d, range(d.shape[0]))
    flipped = d[::-1, ::-1].copy()
    _pass(flipped, range(flipped.shape[0]))
    return flipped[::-1, ::-1].copy()


def clearance_at(p, grid, info):
    """Metres to the nearest wall at p; 0 outside the map."""
    qx, qy = world_to_pixel(p['x'], p['y'], info)
    x, y = math.floor(qx), math.floor(qy)
    if x < 0 or y < 0 or x >= grid.shape[1] or y >= grid.shape[0]:
        return 0.0
    return float(grid[y, x]) * info['resolution']


def line_is_clear(a, b, grid, info, clearance_m=CLEARANCE_M):
    ax, ay = world_to_pixel(a['x'], a['y'], info)
    bx, by = world_to_pixel(b['x'], b['y'], info)
    length = math.hypot(bx - ax, by - ay)
    need = clearance_m / info['resolution']
    steps = max(1, math.ceil(length / STEP_PX))
    h, w = grid.shape
    for s in range(steps + 1):
        t = s / steps
        x = math.floor(ax + (bx - ax) * t)
        y = math.floor(ay + (by - ay) * t)
        if x < 0 or y < 0 or x >= w or y >= h:
            return False
        from_end = min(t, 1 - t) * length
        if grid[y, x] < min(need, 1 + from_end):
            return False
    return True


def curved_path(a, b, grid, info, clearance_m=CLEARANCE_M, max_ratio=MAX_CURVE_RATIO,
                margin_m=CURVE_MARGIN_M, cell_m=CURVE_CELL_M):
    """Shortest walkable way a -> b (A* on 5 cm cells), at most max_ratio x the straight line.

    {len, path} or None. Near either end the clearance asked for shrinks, so a pin close to a
    wall can still be reached.
    """
    straight = math.hypot(b['x'] - a['x'], b['y'] - a['y'])
    limit = straight * max_ratio
    cell = cell_m
    x0 = min(a['x'], b['x']) - margin_m
    y0 = min(a['y'], b['y']) - margin_m
    cols = math.ceil((max(a['x'], b['x']) + margin_m - x0) / cell)
    rows = math.ceil((max(a['y'], b['y']) + margin_m - y0) / cell)
    res = info['resolution']
    need = clearance_m / res
    gh, gw = grid.shape

    def centre(c, r):
        return {'x': x0 + (c + 0.5) * cell, 'y': y0 + (r + 0.5) * cell}

    def walkable(c, r):
        wx, wy = x0 + (c + 0.5) * cell, y0 + (r + 0.5) * cell
        qx, qy = world_to_pixel(wx, wy, info)
        px, py = math.floor(qx), math.floor(qy)
        if px < 0 or py < 0 or px >= gw or py >= gh:
            return False
        from_end = min(math.hypot(wx - a['x'], wy - a['y']),
                       math.hypot(wx - b['x'], wy - b['y'])) / res
        return grid[py, px] >= min(need, 1 + from_end)

    sc, sr = math.floor((a['x'] - x0) / cell), math.floor((a['y'] - y0) / cell)
    gc, gr = math.floor((b['x'] - x0) / cell), math.floor((b['y'] - y0) / cell)
    n = cols * rows
    g = np.full(n, np.inf, dtype=np.float32)
    parent = np.full(n, -1, dtype=np.int64)
    state = np.zeros(n, dtype=np.uint8)   # 0 unseen, 1 walkable, 2 blocked, 3 closed

    def h(c, r):
        dx, dy = abs(c - gc), abs(r - gr)
        return (max(dx, dy) + (SQRT2 - 1) * min(dx, dy)) * cell

    steps = ((1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0),
             (1, 1, SQRT2), (1, -1, SQRT2), (-1, 1, SQRT2), (-1, -1, SQRT2))
    start = sr * cols + sc
    g[start] = 0
    open_heap = [(h(sc, sr), start)]
    while open_heap:
        f, i = heapq.heappop(open_heap)
        if state[i] == 3:
            continue
        if f > limit:
            return None
        state[i] = 3
        c, r = i % cols, i // cols
        if c == gc and r == gr:
            cells = []
            k = i
            while k != -1:
                cells.append(int(k))
                k = parent[k]
            cells.reverse()
            path = [{'x': a['x'], 'y': a['y']}]
            for m in range(3, len(cells) - 1, 4):
                path.append(centre(cells[m] % cols, cells[m] // cols))
            path.append({'x': b['x'], 'y': b['y']})
            return {'len': max(straight, float(g[i])), 'path': path}
        gi = float(g[i])
        for dc, dr, k in steps:
            nc, nr = c + dc, r + dr
            if nc < 0 or nr < 0 or nc >= cols or nr >= rows:
                continue
            j = nr * cols + nc
            if state[j] in (2, 3):
                continue
            if state[j] == 0:
                state[j] = 1 if walkable(nc, nr) else 2
                if state[j] == 2:
                    continue
            ng = gi + k * cell
            if ng < g[j]:
                g[j] = ng
                parent[j] = i
                heapq.heappush(open_heap, (ng + h(nc, nr), j))
    return None


def way_between(a, b, grid, info, max_ratio=MAX_CURVE_RATIO, margin_m=CURVE_MARGIN_M,
                cell_m=CURVE_CELL_M):
    """The straight line when it is clear, else a curved way; {len, path, curved} or None."""
    if line_is_clear(a, b, grid, info):
        return {'len': math.hypot(b['x'] - a['x'], b['y'] - a['y']),
                'path': [{'x': a['x'], 'y': a['y']}, {'x': b['x'], 'y': b['y']}],
                'curved': False}
    c = curved_path(a, b, grid, info, max_ratio=max_ratio, margin_m=margin_m, cell_m=cell_m)
    return {**c, 'curved': True} if c else None
