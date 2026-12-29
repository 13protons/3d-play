"""Spend detailed Neural Earth tiles only where they show. Test only.

detail.py choose <lod> <rough lod> <rough folder> <pad x km> <pad y km> <radius km> <near km>
  prints the tiles to generate: those with land that are near the pad or on a coast. Open sea never
  needs detail. Rough heights cannot tell flat land from hilly, so far inland goes without by distance.
detail.py fill <lod> <rough lod> <rough folder> <pad x km> <pad y km> <radius km> <detail folder> <out folder>
  writes every tile within the radius: detail where it exists, easing into the rough ground elsewhere.
"""
import glob, os, sys
import numpy as np
from scipy.ndimage import distance_transform_edt, map_coordinates

mode, lod, rough_lod, rough_folder, px, py, radius, last = *sys.argv[1:9],
lod, rough_lod = int(lod), int(rough_lod)
px, py, radius = float(px) * 1000, float(py) * 1000, float(radius) * 1000
N, HALO, SEA_FLOOR, EASE = 256, 24, -60, 25  # EASE in points
size = lambda level: N * 30 * 2**level

def load(folder, level):
    found = {}
    for path in glob.glob(f'{folder}/{level}_*.f32'):
        _, x, y = os.path.basename(path)[:-4].split('_')
        found[int(x), int(y)] = np.fromfile(path, '<f4').reshape(N + 2 * HALO, -1)[HALO:-HALO, HALO:-HALO].clip(SEA_FLOOR)
    return found

def join(tiles, xs, ys):
    grid = np.full((len(ys) * N, len(xs) * N), np.nan, '<f4')
    for (x, y), z in tiles.items():
        if x in xs and y in ys:
            j, i = (y - ys[0]) * N, (x - xs[0]) * N
            grid[j:j + N, i:i + N] = z
    return grid

rough = load(rough_folder, rough_lod)
rx, ry = (range(min(k[i] for k in rough), max(k[i] for k in rough) + 1) for i in (0, 1))
rough = join(rough, rx, ry)
S, step = size(lod), 30 * 2**lod

def reach(x, y):
    return np.hypot(max(x * S - px, px - (x + 1) * S, 0), max(y * S - py, py - (y + 1) * S, 0))

def upsampled(x0, y0, w, h):
    at = lambda start, first, n: ((start + (np.arange(n) + .5) * step) - first * size(rough_lod)) / (30 * 2**rough_lod) - .5
    Y, X = np.meshgrid(at(y0, ry[0], h), at(x0, rx[0], w), indexing='ij')
    return map_coordinates(rough, [Y, X], order=1, mode='nearest')

r = int(radius // S) + 2
cx, cy = int(px // S), int(py // S)
wanted = [(x, y) for y in range(cy - r, cy + r + 1) for x in range(cx - r, cx + r + 1) if reach(x, y) < radius]
if mode == 'choose':
    chosen = []
    for x, y in wanted:
        land = upsampled(x * S, y * S, N, N) > 0
        if land.any() and (not land.all() or reach(x, y) < float(last) * 1000): chosen.append((x, y))
    print(*(f'{lod},{x},{y}' for x, y in sorted(chosen, key=lambda t: reach(*t))))
    print(f'{len(chosen)} of {len(wanted)} tiles', file=sys.stderr)
else:
    out = sys.argv[9]
    os.makedirs(out, exist_ok=True)
    xs, ys = (range(min(t[i] for t in wanted), max(t[i] for t in wanted) + 1) for i in (0, 1))
    detail = join(load(last, lod), xs, ys)
    has = ~np.isnan(detail)
    base = upsampled(xs[0] * S, ys[0] * S, len(xs) * N, len(ys) * N)
    t = np.ones(has.shape) if has.all() else np.clip(distance_transform_edt(has) / EASE, 0, 1)
    z = base + (np.where(has, detail, base) - base) * t * t * (3 - 2 * t)
    assert np.isfinite(z[has]).all()
    for x, y in wanted:
        tile = np.zeros((N + 2 * HALO,) * 2, '<f4')
        j, i = (y - ys[0]) * N, (x - xs[0]) * N
        tile[HALO:-HALO, HALO:-HALO] = z[j:j + N, i:i + N]
        tile.tofile(f'{out}/{lod}_{x}_{y}.f32')
