"""The planet's colour and relief as pictures, from the world's layers and planetHeights.mjs.

planetPicture.py <world folder with cover.f32> <pad longitude there> <heights.f32 ...> <textures folder>
surface.webp: colour of the land everywhere, alpha 127 in water and 255 on land.
relief.webp: red and green are the ground's slope to the east and north, blue is how shallow the sea is.
"""
import json, math, sys
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
from scipy.spatial import cKDTree

world, pad_lon, *parts, out = sys.argv[1:]
pad_lon = float(pad_lon)
W, H, RADIUS = 4096, 2048, 6371000
# Slopes are gentle seen from space, and the light is soft: drawn this many times steeper, or mountains would not show.
# Whole ranges far more than single mountains, which would look like grain.
STEEPER, RANGES_STEEPER = 9, 58

fine = np.concatenate([np.fromfile(p, '<f4') for p in parts]).reshape(2 * H, 2 * W)
dry, fine = fine > 0, np.abs(fine)
half = lambda a: a.reshape(H, 2, W, 2).mean((1, 3))

lat = np.pi / 2 - (np.arange(2 * H) + .5) / (2 * H) * np.pi
step = np.pi * RADIUS / (2 * H)
east = (np.roll(fine, -1, 1) - np.roll(fine, 1, 1)) / (2 * step * np.maximum(np.cos(lat), .02))[:, None]
north = -np.gradient(fine, axis=0) / step
rough = half(np.hypot(east, north))
east, north, height, land = half(east), half(north), half(fine), half(dry.astype('f4'))

g = json.load(open(f'{world}/graph.json'))
raw, f, i = np.fromfile(f'{world}/fields.f32', '<f4'), {}, 0
for k, count in g['fields'].items():
    f[k] = raw[i:i + count]
    i += count
xyz, cell_height = f['xyz'].reshape(-1, 3), f['elevation'] * 1000
cover = np.fromfile(f'{world}/cover.f32', '<f4').reshape(-1, 7)
warmest = np.max([f[f'temperature_month_{m}'] for m in range(1, 13)], 0)
is_land = cell_height > 0

rng = np.random.default_rng(1969)
def noise(size):
    # Cells round the planet, blurred: about -1 to 1.
    n = gaussian_filter(rng.standard_normal((H, W)), size, mode=('nearest', 'wrap'))
    return n / (2 * n.std())

la = np.pi / 2 - (np.arange(H) + .5) / H * np.pi
lo = (np.arange(W) + .5) / W * 2 * np.pi - 2 * np.pi + math.radians(pad_lon)
lo, la = np.meshgrid(lo, la)
# The layers' cells are 50 km wide: read a little off their place, so that no border follows a cell's edge.
la2, lo2 = la + .006 * (noise(3) + noise(9)), lo + .006 * (noise(3) + noise(9)) / np.maximum(np.cos(la), .1)
points = np.stack([np.cos(la2) * np.cos(lo2), np.sin(la2), np.cos(la2) * np.sin(lo2)], -1).reshape(-1, 3)

def spread(values, of, k):
    d, near = cKDTree(xyz[of]).query(points, k=k, workers=4)
    w = np.exp(-(d / d[:, 3:4]) ** 2 * 1.5)
    w /= w.sum(1, keepdims=True)
    return [(v[of][near] * w).sum(1).reshape(H, W) for v in values]

# Land's own values run on under the sea, as the shore is drawn finer than this.
tree, grass, needle, snow, warm, cold, base = spread(
    [cover[:, 1], cover[:, 2], cover[:, 3], cover[:, 4], warmest, f['bio1'], cell_height], is_land, 6)
sea_depth, frozen = spread([np.minimum(cell_height, 0), ((f['bio1'] < -12) & ~is_land).astype('f4')], np.ones(len(xyz), bool), 6)

smooth = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))
mix = lambda a, b, t: a + (b - a) * t[..., None]
c = lambda *rgb: np.broadcast_to(np.array(rgb, 'f4'), (H, W, 3))

# Colder than the cell by the height above it.
drop = -.0065 * (height - np.maximum(base, 0)) * (land > 0)
warm, cold = warm + drop, cold + drop
patchy = noise(1.2) + .7 * noise(5)
trees = tree
tree = np.clip(tree * smooth(6, 12, warm + patchy) * (1 + .25 * patchy), 0, 1)
tree *= 1 - .7 * smooth(.12, .3, rough)
# Where trees thin out grass grows, unless it is too steep or cold for it.
grass = grass * (1 + .25 * patchy) + np.maximum(trees - tree, 0) * smooth(3, 7, warm) * (1 - .6 * smooth(.12, .3, rough))
grass = np.clip(np.minimum(grass, 1 - tree), 0, 1)
bare = np.clip(1 - tree - grass, 0, 1)

forest = mix(c(48, 68, 36), c(40, 55, 42), needle)
meadow = mix(c(126, 122, 74), c(94, 108, 54), smooth(.2, .8, tree + grass))
meadow = mix(meadow, c(112, 108, 82), smooth(8, 0, cold))
ground = mix(c(150, 138, 120), c(206, 172, 124), smooth(6, 20, cold))
ground = mix(ground, c(176, 128, 88), np.clip(.45 * noise(14) + .2, 0, 1))
ground = mix(ground, c(120, 104, 90), .8 * smooth(.05, .25, rough))
colour = forest * tree[..., None] + meadow * grass[..., None] + ground * bare[..., None]
colour = colour * (1 + .07 * patchy)[..., None]
white = np.maximum(smooth(7, 1.5, warm + patchy), smooth(.6, .95, snow))
colour = mix(colour, c(238, 243, 248), white * (1 - .35 * smooth(.1, .3, rough)))

ice = frozen > .5
colour[ice] = [228, 235, 241]
alpha = 127.5 + 127.5 * np.maximum(land, ice)
Image.fromarray(np.clip(np.dstack([colour, alpha]), 0, 255).astype('u1'), 'RGBA').save(f'{out}/surface.webp', quality=88, alpha_quality=100, exact=True, method=4)

# Squared toward 0, where most slopes are.
pack = lambda slope: 127.5 + 127.5 * np.sign(slope) * np.sqrt(np.minimum(1, np.abs(slope) / 2)) * (land > 0)
ranges = gaussian_filter(height, 3, mode=('nearest', 'wrap'))
step *= 2
range_east = (np.roll(ranges, -1, 1) - np.roll(ranges, 1, 1)) / (2 * step * np.maximum(np.cos(la), .02))
range_north = -np.gradient(ranges, axis=0) / step
east, north = STEEPER * east + RANGES_STEEPER * range_east, STEEPER * north + RANGES_STEEPER * range_north
# In steps of 2, which nobody sees and which halves the file.
pack2 = lambda slope: 2 * np.round(pack(slope) / 2)
shallow = 255 * np.exp(sea_depth / 700) * smooth(-6000, -100, sea_depth) 
blue = np.where(land > 0, 255, 4 * np.round(shallow / 4))
Image.fromarray(np.clip(np.dstack([pack2(east), pack2(north), blue]), 0, 255).astype('u1'), 'RGB').save(f'{out}/relief.webp', lossless=True, method=3)
print('rough p50 p90 p99', np.percentile(rough[land > .5], [50, 90, 99]).round(3), 'drawn', np.percentile(np.abs(east[land > .5]), [50, 90, 99]).round(3))
