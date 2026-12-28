"""Neural Earth output -> plain grids for buildEarthMaps.mjs, and the colour map. Test only.

prepare.py <world folder> <folder of 2_x_y.f32 tiles> <folder of 0_x_y.f32 tiles> <lat> <lon> <pad x km> <pad y km> <out folder> <texture.png>
lat, lon: the direction the tiles were made around. pad x, y: the pad from there, east and south.
"""
import glob, json, math, os, sys
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree

world, mid, fine, lat, lon, px, py, out, picture = sys.argv[1:]
lat, lon, px, py = map(float, (lat, lon, px, py))
os.makedirs(out, exist_ok=True)
C = 2 * math.pi * 6371000

la, lo = math.radians(lat), math.radians(lon)
t = np.array([math.cos(la) * math.cos(lo), math.sin(la), math.cos(la) * math.sin(lo)])
e = np.array([-math.sin(lo), 0, math.cos(lo)])
n = np.array([-math.sin(la) * math.cos(lo), math.cos(la), -math.sin(la) * math.sin(lo)])
a, b = px * 1000 / C * 2 * math.pi, -py * 1000 / C * 2 * math.pi
pad = t * math.cos(b) * math.cos(a) + n * math.sin(b) + e * math.cos(b) * math.sin(a)
pad_lat, pad_lon = math.degrees(math.asin(pad[1])), math.degrees(math.atan2(pad[2], pad[0]))

meta = {'pad': [pad_lat, pad_lon], 'towards': t.tolist(), 'north': n.tolist(), 'east': e.tolist(), 'circumference': C}
for name, folder, lod in (('mid', mid, 2), ('fine', fine, 0)):
    tiles = {tuple(map(int, os.path.basename(f)[:-4].split('_')[1:])): f for f in glob.glob(f'{folder}/{lod}_*.f32')}
    xs, ys = [k[0] for k in tiles], [k[1] for k in tiles]
    w, h = max(xs) - min(xs) + 1, max(ys) - min(ys) + 1
    grid = np.full((h * 256, w * 256), np.nan, '<f4')
    for (x, y), f in tiles.items():
        r, c = (y - min(ys)) * 256, (x - min(xs)) * 256
        grid[r:r + 256, c:c + 256] = np.fromfile(f, '<f4').reshape(304, 304)[24:-24, 24:-24]
    grid.tofile(f'{out}/{name}.f32')
    s = 30 * 2 ** lod
    meta[name] = {'width': w * 256, 'height': h * 256, 'spacing': s, 'left': min(xs) * 256 * s, 'top': min(ys) * 256 * s}

g = json.load(open(f'{world}/graph.json'))
raw, f, i = np.fromfile(f'{world}/fields.f32', '<f4'), {}, 0
for k, count in g['fields'].items():
    f[k] = raw[i:i + count]
    i += count
xyz, height = f['xyz'].reshape(-1, 3), f['elevation'] * 1000
tree, land = cKDTree(xyz), height > 0

def directions(w, h):
    # The game's longitude, with the pad at 180 where the scenarios put it.
    o = (np.arange(w) + .5) / w * 2 * np.pi - np.pi - np.pi + math.radians(pad_lon)
    l = np.pi / 2 - (np.arange(h) + .5) / h * np.pi
    o, l = np.meshgrid(o, l)
    return np.stack([np.cos(l) * np.cos(o), np.sin(l), np.cos(l) * np.sin(o)], -1).reshape(-1, 3)

def spread(values, points, from_tree, k=10):
    d, near = from_tree.query(points, k=k, workers=-1)
    w = np.exp(-(d / d[:, 3:4]) ** 2 * 1.5)
    w /= w.sum(1, keepdims=True)
    return (values[near] * (w if values.ndim == 1 else w[..., None])).sum(1)

W, H = 1800, 900
planet = spread(height, directions(W, H), tree).reshape(H, W).astype('<f4')
planet.tofile(f'{out}/planet.f32')
meta['planet'] = {'width': W, 'height': H}

W, H = 2048, 1024
points = directions(W, H)
colour = np.stack([f[f'biome_{c}'] for c in range(3)], -1)
if colour.max() <= 1.01: colour = colour * 255
rgb = spread(colour[land], points, cKDTree(xyz[land]), 6)  # land colours run on under the sea
frozen = spread((f['bio1'] < -12).astype(float) * ~land, points, tree)
is_land = np.clip(spread(land.astype(float), points, tree) * 3 - 1, 0, 1)
rgb = np.where(frozen[:, None] > .5, [225, 232, 238], rgb)
alpha = 127.5 + 127.5 * np.maximum(is_land, frozen > .5)
Image.fromarray(np.clip(np.column_stack([rgb, alpha]), 0, 255).astype('u1').reshape(H, W, 4), 'RGBA').save(picture, optimize=True)
json.dump(meta, open(f'{out}/meta.json', 'w'))
print('pad', pad_lat, pad_lon, meta['mid'], meta['fine'])
