"""The launch pad, near and far. Not a part of a craft, so it is built by itself:

/Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup --python-exit-code 1 \\
  --python scripts/parts/launch_pad.py -- [folder]

Metres, with the levelled ground at z = 0, x to the east, y to the north and z up. The sizes of the concrete are those of
src/sim/terrain/launchPad.ts, where craft stand.

It is made three times. The full pad has every bolt and is never saved: pictures of it, taken straight on under an even
sky, fill one texture. The near pad is a few boxes and sheets that wear those pictures, and the far pad wears pictures
of the near one. The game lights them by itself, so the pictures hold only color and the shade of corners. A second
texture of plain concrete lies over the near one in metres, or the slab would be a blur beside the craft.
"""
import math
import os
import sys
import tempfile

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True
import kit  # noqa: E402
from kit import TAU, bolts, box, material, pipe, ring, rod, turned  # noqa: E402

SLAB, SLAB_TOP, BLOCK, DECK = 50, 1, 16, 9
FOUNDATION = 6
TRENCH, UNDER = 5, 7.5  # Half its width, and the underside of the deck over it.
# The fins of the widest rocket reach 4.1 m out and hang 0.2 m over the deck, and a tail may swing as it climbs.
HOLE, RING, CLEAR = 1.4, 4.3, 5
TOWER, LEG, BAY, BAYS = Vector((-10.8, 0, DECK)), 2.4, 5, 6
TOP = DECK + BAY * BAYS
MASTS = [(x, y) for x in (-44, 44) for y in (-44, 44)]
TANK, TANK_RADIUS = Vector((-33, -18, 4)), 2
X, Y, Z = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))


# --- Looks

def either(n, *shares):
    total = shares[0]
    for share in shares[1:]:
        total = n.math('MAXIMUM', total, share)
    return total


def times(n, *shares):
    total = shares[0]
    for share in shares[1:]:
        total = n.math('MULTIPLY', total, share)
    return total


def less(n, a, b):
    return n.math('SUBTRACT', a, b)


def more(n, a, b):
    return n.math('ADD', a, b)


def matte(n, color):
    shader = n.node('ShaderNodeBsdfDiffuse', color)
    n.node('ShaderNodeOutputMaterial', shader.outputs[0])
    return n.material


@material
def concrete(n):
    """Poured concrete with rain stains, soot where the flame goes, and paint around the ring."""
    color = n.mix(n.span(n.noise(.12), .35, .65), (.36, .345, .31), (.47, .455, .415))
    color = n.mix(n.span(n.noise(.7, 6.), .5, .75, 0., .5), color, (.21, .20, .18))
    up = n.math('ABSOLUTE', n.node('ShaderNodeSeparateXYZ', n.node('ShaderNodeNewGeometry').outputs['Normal']).outputs[2])
    wall = less(n, 1, up)
    high = n.span(n.z, 1, 9, .25, 1.)
    color = n.mix(times(n, n.span(n.noise(1.1, 4., (1., 1., .06)), .48, .72, 0., .75), wall, high), color, (.12, .11, .095))
    color = n.mix(times(n, n.span(n.noise(.8, 3., (1., 1., .05)), .62, .75, 0., .6), wall), color, (.26, .12, .05))
    out = n.math('SQRT', more(n, times(n, n.x, n.x), times(n, n.y, n.y)))
    along = n.math('ABSOLUTE', n.y)
    aside = n.math('ABSOLUTE', n.x)
    wobble = less(n, n.noise(.5, 5.), .5)
    on_deck = n.span(n.z, 8.8, 8.95)
    circle = times(n, on_deck, n.span(n.math('ABSOLUTE', less(n, out, 7.2)), .2, .14), n.span(n.noise(2.2, 5.), .62, .5))
    color = n.mix(times(n, circle, .8), color, (.62, .43, .06))
    # Blown outwards in streaks: the noise hardly changes along the way out.
    way = n.node('ShaderNodeCombineXYZ', n.math('DIVIDE', n.x, out), n.math('DIVIDE', n.y, out), times(n, out, .05)).outputs[0]
    streaks = n.node('ShaderNodeTexNoise', way, None, 7., 4.).outputs[0]
    blast = times(n, on_deck, n.span(more(n, out, times(n, less(n, streaks, .5), 11.)), 12.5, 3.))
    color = n.mix(times(n, blast, .93), color, (.04, .036, .033))
    fan = less(n, aside, times(n, n.math('MAXIMUM', less(n, along, 16), 0), .22))
    flame = times(n, n.span(more(n, fan, times(n, wobble, 5.)), 7., 3.8), n.span(more(n, along, times(n, wobble, 22.)), 46, 15), n.span(n.z, 8.7, 8.2))
    return matte(n, n.mix(times(n, flame, .9), color, (.045, .04, .036)))


def worn(n, color, rust=.5, scale=1.):
    """Old paint in the sizes that still show in these pictures."""
    fade = n.mix(n.span(n.noise(.6 * scale), .3, .7), tuple(c * .8 for c in color), tuple(c * 1.15 for c in color))
    spots = n.span(n.noise(3. * scale, 6.), .58, .68, 0., rust)
    dirt = n.span(n.noise(1.6 * scale, 4., (1., 1., .2)), .5, .8, 0., .4)
    return n.mix(n.grime(.25), n.mix(dirt, n.mix(spots, fade, (.11, .05, .025)), (.07, .06, .05)), (.05, .04, .035))


@material
def oxide(n):
    return matte(n, worn(n, (.42, .085, .04), .45))


@material
def gray(n):
    return matte(n, worn(n, (.27, .28, .28), .35))


@material
def dark(n):
    return matte(n, worn(n, (.10, .10, .10), .5))


@material
def cream(n):
    return matte(n, worn(n, (.70, .69, .63), .25, .6))


@material
def yellow(n):
    return matte(n, worn(n, (.62, .40, .035), .4))


@material
def burnt(n):
    """Steel in the flame: black, brown and ash."""
    color = n.mix(n.span(n.noise(.5, 5.), .35, .65), (.13, .10, .08), (.045, .042, .04))
    return matte(n, n.mix(n.span(n.noise(1.7, 5.), .55, .75), color, (.25, .19, .14)))


@material
def lens(n):
    return matte(n, (.95, .92, .8))


@material
def letters(n):
    return matte(n, n.mix(n.span(n.noise(1.5, 6.), .45, .62), (.05, .05, .055), (.30, .29, .26)))


def striped(n, along, across, period, base):
    return n.mix(n.math('LESS_THAN', n.math('FLOORED_MODULO', more(n, along, across), period), period / 2), base, (.03, .03, .03))


@material
def hazard(n):
    x, y = (less(n, v, at) for v, at in zip((n.x, n.y), SITES['hazard']))
    return matte(n, striped(n, x, y, 1, worn(n, (.70, .46, .04), .5)))


@material
def plate(n):
    """The launch ring laid straight: the hole at y = 0, the rim at 2.9."""
    x, y = (less(n, v, at) for v, at in zip((n.x, n.y), SITES['ring']))
    color = striped(n, x, y, RING_STEP / 3, worn(n, (.66, .43, .04), .7))
    color = n.mix(n.span(n.math('ABSOLUTE', less(n, y, 2.45)), .28, .25), worn(n, (.23, .23, .23), .6), color)
    heat = n.span(more(n, y, times(n, less(n, n.noise(1.2, 5.), .5), 1.6)), 2.3, .5)
    return matte(n, n.mix(times(n, heat, .9), color, (.05, .04, .036)))


@material
def slabs(n):
    """Plain concrete in four pours of 8 m, near white: it darkens what it lies on. Its joints hide where it repeats."""
    x, y = (less(n, v, at) for v, at in zip((n.x, n.y), SITES['detail']))
    joint = lambda v: n.math('ABSOLUTE', less(n, n.math('FLOORED_MODULO', more(n, v, 4), 8), 4))
    edge = n.math('MINIMUM', joint(x), joint(y))
    pour = n.node('ShaderNodeTexWhiteNoise', n.node('ShaderNodeCombineXYZ', *(n.math('FLOOR', n.math('DIVIDE', v, 8)) for v in (x, y)), 3.).outputs[0]).outputs[0]
    tone = more(n, n.span(pour, 0, 1, .84, .93), times(n, less(n, n.noise(.9, 8.), .5), .3))
    tone = more(n, tone, times(n, less(n, n.noise(14., 3.), .5), .22))
    pits = n.span(n.noise(7., 2.), .68, .73, 0., .28)
    crack = n.node('ShaderNodeTexVoronoi', n.node('ShaderNodeVectorMath', n.place, n.node('ShaderNodeTexNoise', n.place, None, 1.5, 4.).outputs[1], operation='ADD').outputs[0],
                   None, .33, feature='DISTANCE_TO_EDGE').outputs[0]
    cracks = times(n, n.span(crack, .012, .003), n.span(n.noise(.25), .5, .58), .25)
    stain = n.span(edge, .7, .05, 0., .1)
    tone = less(n, less(n, less(n, tone, pits), cracks), more(n, stain, n.span(edge, .05, .03, 0., .45)))
    return matte(n, n.node('ShaderNodeCombineColor', tone, tone, tone).outputs[0])


# --- The full pad, for its pictures

# Where the small things are laid out beside the pad, each facing up with its lower left corner here.
SITES = {name: (200 + 40 * i, 0) for i, name in enumerate((
    'hazard', 'ring', 'detail', 'rail', 'red', 'gray', 'grating', 'ladder', 'flight', 'truss', 'mast', 'lamps', 'cream',
    'yellow', 'burnt', 'hut', 'cabin', 'treads'))}
RING_STEP = TAU * (HOLE + RING) / 2 / 8


def at(site, x=0, y=0, z=0):
    return Matrix.Translation((SITES[site][0] + x, SITES[site][1] + y, z))


def write(text, size, place, turn):
    curve = bpy.data.curves.new('text', 'FONT')
    curve.body, curve.size, curve.align_x = text, size, 'CENTER'
    curve.materials.append(kit.MATERIALS['letters']())
    ob = bpy.data.objects.new('text', curve)
    bpy.context.collection.objects.link(ob)
    ob.location, ob.rotation_euler = place, turn


def deflector_height(y):
    return 1.05 + 5.4 * max(0, 1 - abs(y) / 7.5) ** 1.8


def full_concrete():
    box((2 * SLAB, 2 * SLAB, 7), 'concrete', Matrix.Translation((0, 0, SLAB_TOP - 3.5)))
    side, beside = BLOCK - TRENCH, BLOCK - HOLE
    for way in (-1, 1):
        box((side, 2 * BLOCK, UNDER - 1), 'concrete', Matrix.Translation((way * (BLOCK - side / 2), 0, (UNDER + 1) / 2)))
        box((beside, 2 * BLOCK, DECK - UNDER), 'concrete', Matrix.Translation((way * (BLOCK - beside / 2), 0, (DECK + UNDER) / 2)))
        box((2 * HOLE, beside, DECK - UNDER), 'concrete', Matrix.Translation((0, way * (BLOCK - beside / 2), (DECK + UNDER) / 2)))
        # Steel edges on the mouth of the trench.
        for x in (-TRENCH, TRENCH):
            box((.25, .25, UNDER - 1), 'burnt', Matrix.Translation((x, way * (BLOCK - .08), (UNDER + 1) / 2)))
        box((2 * TRENCH, .25, .3), 'burnt', Matrix.Translation((0, way * (BLOCK - .08), UNDER + .1)))
        write('PAD 1', 2.8, (way * (BLOCK + .01), way * 8.5, 4.2), (math.pi / 2, 0, way * math.pi / 2))
        # Buttresses, and a pipe along the foot of the wall.
        for y in (-12, -6, 0, 14):
            box((.5, .6, 6.5), 'concrete', Matrix.Translation((way * BLOCK, way * y, 4.25)), .05)
        rod((way * (BLOCK + .3), -16, 1.6), (way * (BLOCK + .3), 16, 1.6), .14, 'gray')
    rows = [deflector_height(y) for y in range(-7, 8)]
    kit._grid([[(-5, y, z), (5, y, z), (5, y, .9), (-5, y, .9)] for y, z in zip(range(-7, 8), rows)], range(15), [20] * 15, 'burnt', Matrix(), 1, 1)
    for x in range(-4, 5, 2):
        pipe([(x, y, deflector_height(y) + .02) for y in range(-7, 8)], .07, 'dark')
    # What lies flat on the deck: the ring's foot, the tower's, a covered cable trough, drains.
    turned([(RING + .5, DECK + .04), (RING + .5, DECK)], 'dark', sides=64)
    turned([(RING, DECK + .04), (RING + .5, DECK + .04)][::-1], 'dark', sides=64)
    bolts(RING + .25, DECK + .04, 48, .07, 'gray')
    for x in (-LEG, LEG):
        for y in (-LEG, LEG):
            foot = TOWER + Vector((x, y, .04))
            box((1.1, 1.1, .08), 'dark', Matrix.Translation(foot))
            for dx in (-.4, .4):
                for dy in (-.4, .4):
                    box((.16, .16, .1), 'gray', Matrix.Translation(foot + Vector((dx, dy, .05))))
    for k in range(4):
        box((.94, .9, .08), 'gray', Matrix.Translation((-7.9 + k, 0, DECK + .03)))
    for k in range(13):
        box((.9, .94, .08), 'gray', Matrix.Translation((-13.9, 15.2 - k, DECK + .03)))
        box((.9, .94, .08), 'gray', Matrix.Translation((-13.9, -15.2 + k, DECK + .03)))
    for x, y in ((9, 9), (9, -9), (-5, 12), (-5, -12)):
        for k in range(9):
            box((1.2, .06, .06), 'dark', Matrix.Translation((x, y + k * .13, DECK + .02)))
    # On the slab: joints of the flame trough and the line from the tank.
    for way in (-1, 1):
        for k in range(12):
            box((.9, 1.9, .1), 'gray', Matrix.Translation((18 * way, -11 + 2 * k, SLAB_TOP + .03)))


def profile_beam(site, paint):
    """A riveted girder side, 5 m long and .4 across."""
    box((6, .4, .2), paint, at(site, 2.5, .2, -.1))
    for y in (.05, .35):
        box((6, .1, .04), paint, at(site, 2.5, y, .02))
        for k in range(-4, 29):
            turned([(.001, .07), (.03, .06), (.045, .04)], paint, at(site, k * .2, y), 8)


def full_pieces():
    """Everything that is repeated, once. What is see-through between is so in the texture."""
    box((12, .6, .1), 'hazard', at('hazard', 4, .15, -.05))
    box((9, 4, .2), 'plate', at('ring', 1, 1.4, -.1))
    for k in range(-4, 9):
        x = RING_STEP * (k + .5) / 4
        for y in (.18, 2.05, 2.8):
            turned([(.001, .05), (.05, .05), (.06, 0)], 'dark', at('ring', x, y), 6)
    for x in (0, RING_STEP):
        box((.03, 4, .02), 'dark', at('ring', x, 1.4, .005))
    box((40, 40, .2), 'slabs', at('detail', 8, 8, -.1))
    for z in (.5, 1.04):
        rod(at('rail', -1, z) @ Vector(), at('rail', 9, z) @ Vector(), .035, 'yellow')
    for x in range(0, 9, 2):
        rod(at('rail', x, -.2) @ Vector(), at('rail', x, 1.04) @ Vector(), .04, 'yellow')
    box((10, .14, .03), 'yellow', at('rail', 4, .07))
    profile_beam('red', 'oxide')
    profile_beam('gray', 'gray')
    for k in range(25):
        box((.035, 5, .06), 'dark', at('grating', k * .2, 2.4))
        box((5, .035, .06), 'dark', at('grating', 2.4, k * .2))
    for x in (.05, 2.4, 4.75):
        for turn in (0, 1):
            box((.16, 5, .1) if turn else (5, .16, .1), 'oxide', at('grating', x if turn else 2.4, 2.4 if turn else x))
    for x in (.1, .7):
        rod(at('ladder', x, -1) @ Vector(), at('ladder', x, 6) @ Vector(), .04, 'yellow')
    for k in range(-2, 18):
        rod(at('ladder', .1, k * .3125) @ Vector(), at('ladder', .7, k * .3125) @ Vector(), .025, 'yellow')
    for k in range(-1, 7):
        box((.8, .08, .03), 'yellow', at('ladder', .4, k * .833, .05))
    # Stairs in the tower, from aside: a stringer with its rail.
    box((7, .3, .05), 'oxide', at('flight', 3.3, .2))
    rod(at('flight', -1, 1.15) @ Vector(), at('flight', 8, 1.15) @ Vector(), .04, 'yellow')
    for k in range(8):
        rod(at('flight', k * .95, .2) @ Vector(), at('flight', k * .95, 1.15) @ Vector(), .03, 'yellow')
    for y in (.07, 1.23):
        box((8, .13, .1), 'oxide', at('truss', 3, y))
    for k in range(-1, 7):
        box((.1, 1.2, .08), 'oxide', at('truss', k, .65))
        rod(at('truss', k, .07) @ Vector(), at('truss', k + 1, 1.23) @ Vector(), .045, 'oxide')
    for x in (.06, .94):
        box((.11, 12, .1), 'gray', at('mast', x, 4.5))
    for k in range(-1, 10):
        box((1, .07, .05), 'gray', at('mast', .5, k))
        rod(at('mast', .06 + .88 * (k % 2), k) @ Vector(), at('mast', .94 - .88 * (k % 2), k + 1) @ Vector(), .035, 'gray')
    box((3.4, 2.4, .1), 'dark', at('lamps', 1.5, 1, -.1))
    for k in range(6):
        middle = at('lamps', .5 + k % 3, .5 + k // 3)
        turned([(.42, 0), (.45, .15), (.38, .15), (.34, .02)][::-1], 'gray', middle, 32)
        turned([(.001, .06), (.34, .02)], 'lens', middle, 32)
    box((12, 12, .1), 'cream', at('cream', 3, 3, -.05))
    for k in range(-1, 5):
        box((.06, 12, .05), 'cream', at('cream', k * 2, 3))
        box((12, .03, .03), 'dark', at('cream', 3, k * 2))
    box((6, 2, .1), 'yellow', at('yellow', 2, .25, -.05))
    for k in range(10):
        turned([(.001, .05), (.03, .05), (.04, 0)], 'dark', at('yellow', .2 + k * .4, .07), 8)
    box((9, 9, .1), 'burnt', at('burnt', 2, 2, -.05))
    for site, paint in (('hut', 'gray'), ('cabin', 'cream')):
        box((3.4, 3.4, .1), paint, at(site, 1.25, 1.25, -.05))
        for k in range(6):
            box((.05, 3.4, .05), paint, at(site, k * .5, 1.25))
    box((.95, 1.9, .06), 'dark', at('hut', .75, .95))
    for k in range(6):
        box((.8, .05, .08), 'gray', at('hut', 1.9, 1.2 + k * .14, .02))
    box((.9, 1.9, .06), 'gray', at('cabin', 1.25, 1))
    box((.45, .4, .1), 'dark', at('cabin', 1.25, 1.55))
    for k in range(-2, 24):
        box((.5, 1.8, .2), 'concrete', at('treads', k * .5 + .25, .8, -.1))
        box((.1, 1.8, .05), 'yellow', at('treads', k * .5 + .05, .8, 0))
        box((.05, 1.8, .03), 'dark', at('treads', k * .5 + .13, .8, 0))


# --- Pictures

class Tile:
    """A rectangle of the world, seen straight on, and where it goes in the texture."""

    def __init__(self, name, pixels, corner, right, up, size, before=.35, behind=1., clear=False, lift=0.):
        self.name, self.pixels, self.size, self.clear = name, pixels, size, clear
        self.corner, self.right, self.up = Vector(corner), Vector(right), Vector(up)
        self.before, self.behind = before, behind
        self.lift = lift  # Stops of exposure, for what the even sky hardly reaches.

    def project(self, point):
        away = Vector(point) - self.corner
        return away.dot(self.right) / self.size[0], away.dot(self.up) / self.size[1]


GUTTER = 3


def pack(tiles, side):
    """Finds each a place, the tallest first, in what the ones before left free."""
    free, spots = [(0, 0, side, side)], {}
    for tile in sorted(tiles, key=lambda t: -t.pixels[1]):
        w, h = (p + 2 * GUTTER for p in tile.pixels)
        gap = min((g for g in free if g[2] >= w and g[3] >= h), key=lambda g: g[3], default=None)
        assert gap, f'{tile.name} does not fit'
        free.remove(gap)
        x, y, wide, tall = gap
        spots[tile.name] = (x, y)
        free += [(x + w, y, wide - w, h), (x, y + h, wide, tall - h)]
    return spots


def photograph(tile, samples, transform='Standard'):
    """The picture of a tile with its gutter, as rows from the bottom."""
    scene = bpy.context.scene
    w, h = (p + 2 * GUTTER for p in tile.pixels)
    wide, tall = (s * (p + 2 * GUTTER) / p for s, p in zip(tile.size, tile.pixels))
    out = tile.right.cross(tile.up)
    data = bpy.data.cameras.new('camera')
    data.type, data.sensor_fit, data.ortho_scale = 'ORTHO', 'HORIZONTAL', wide
    data.clip_start, data.clip_end = .001, tile.before + tile.behind
    camera = bpy.data.objects.new('camera', data)
    middle = tile.corner + tile.right * tile.size[0] / 2 + tile.up * tile.size[1] / 2
    camera.matrix_world = Matrix.Translation(middle + out * tile.before) @ Matrix((tile.right, tile.up, out)).transposed().to_4x4()
    scene.collection.objects.link(camera)
    scene.camera = camera
    tallness = (tall / h) / (wide / w)
    scene.render.pixel_aspect_x, scene.render.pixel_aspect_y = (1, tallness) if tallness >= 1 else (1 / tallness, 1)
    scene.render.resolution_x, scene.render.resolution_y = w, h
    scene.view_settings.view_transform, scene.view_settings.exposure = transform, tile.lift
    scene.cycles.samples = samples
    path = os.path.join(tempfile.gettempdir(), f'pad-{os.getpid()}.png')
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    image = bpy.data.images.load(path)
    pixels = np.array(image.pixels[:], np.float32).reshape(h, w, 4)
    bpy.data.images.remove(image)
    os.remove(path)
    bpy.data.objects.remove(camera)
    return pixels


def fill_gaps(picture, clear):
    """Gives what is see-through the color around it, or its edges would show black."""
    seen = picture[..., 3] > .5
    assert seen.any(), 'Nothing in the picture'
    picture[picture[..., 3] < .05, :3] = picture[seen][:, :3].mean(0)
    if not clear:
        picture[..., 3] = 1
    return picture


class Atlas:
    def __init__(self, name, side, tiles, samples):
        self.side, self.tiles, self.spots = side, {t.name: t for t in tiles}, pack(tiles, side)
        pixels = np.zeros((side, side, 4), np.float32)
        pixels[..., :3], pixels[..., 3] = .3, 1
        for tile in tiles:
            picture = fill_gaps(photograph(tile, samples), tile.clear)
            x, y = self.spots[tile.name]
            pixels[y:y + picture.shape[0], x:x + picture.shape[1]] = picture
        self.image = bpy.data.images.new(name, side, side, alpha=True)
        self.image.pixels.foreach_set(pixels.ravel())
        self.image.update()
        self.image.pack()

    def uv(self, name, share):
        (x, y), (w, h) = self.spots[name], self.tiles[name].pixels
        # A share of the tile within its own edge pixels.
        return tuple((spot + GUTTER + min(max(s, 0), 1) * p) / self.side for spot, s, p in zip((x, y), share, (w, h)))


# --- The pads themselves

class Model:
    def __init__(self, atlas, plain=(0, 0)):
        self.atlas, self.plain = atlas, plain
        self.solid, self.sheets = ([], [], [], []), ([], [], [], [])

    def face(self, points, tile, uvs=None, detail=None, into=None):
        """Corners from the lower left round, seen from outside. Without `uvs` it wears what the picture shows at that place."""
        verts, faces, first, second = into or self.solid
        points = [Vector(p) for p in points]
        uvs = uvs or [self.atlas.tiles[tile].project(p) for p in points]
        faces.append(tuple(range(len(verts), len(verts) + len(points))))
        verts += points
        first += [self.atlas.uv(tile, uv) for uv in uvs]
        second += [detail(p) for p in points] if detail else [self.plain] * len(points)

    def sheet(self, points, tile, uvs=((0, 0), (1, 0), (1, 1), (0, 1))):
        """Seen from both sides."""
        self.face(points, tile, uvs, into=self.sheets)
        self.face([points[i] for i in (1, 0, 3, 2)], tile, [uvs[i] for i in (1, 0, 3, 2)], into=self.sheets)

    def box(self, middle, size, tile, turn=Matrix(), under=False, front=None):
        x, y, z = (s / 2 for s in size)
        place = Matrix.Translation(middle) @ turn
        square = ((0, 0), (1, 0), (1, 1), (0, 1))
        sides = [((-x, -y), (x, -y)), ((x, -y), (x, y)), ((x, y), (-x, y)), ((-x, y), (-x, -y))]
        for i, (a, b) in enumerate(sides):
            self.face([place @ Vector(p) for p in ((*a, -z), (*b, -z), (*b, z), (*a, z))], front if front and not i else tile, square)
        self.face([place @ Vector(p) for p in ((-x, -y, z), (x, -y, z), (x, y, z), (-x, y, z))], tile, square)
        if under:
            self.face([place @ Vector(p) for p in ((-x, y, -z), (x, y, -z), (x, -y, -z), (-x, -y, -z))], tile, square)

    def beam(self, start, end, width, tile='red', deep=None, run=5):
        """Four sides without ends, which sit in other things."""
        start, end = Vector(start), Vector(end)
        place = kit.along(end, start).to_3x3()
        a, b = place.col[0] * width / 2, place.col[1] * (deep or width) / 2
        share = min((end - start).length / run, 1)
        for p, q in ((-a - b, a - b), (a - b, a + b), (a + b, -a + b), (-a + b, -a - b)):
            self.face([start + q, end + q, end + p, start + p], tile, ((0, 0), (share, 0), (share, 1), (0, 1)))

    def tube(self, path, radii, sides, tile, closed=False):
        path = [Vector(p) for p in path]
        count = len(path)
        radii = radii if isinstance(radii, (list, tuple)) else [radii] * count
        rings = []
        aside = None
        for i, p in enumerate(path):
            before, after = path[i - 1 if closed else max(i - 1, 0)], path[(i + 1) % count if closed else min(i + 1, count - 1)]
            way = (after - before).normalized()
            aside = (aside - way * aside.dot(way)).normalized() if aside else way.orthogonal().normalized()
            other = way.cross(aside)
            rings.append([p + (aside * math.cos(TAU * k / sides) + other * math.sin(TAU * k / sides)) * radii[i] for k in range(sides)])
        for i in range(count if closed else count - 1):
            a, b = rings[i], rings[(i + 1) % count]
            for k in range(sides):
                m = (k + 1) % sides
                u = (k / sides, (k + 1) / sides)
                self.face([a[k], a[m], b[m], b[k]], tile, ((u[0], i / count), (u[1], i / count), (u[1], (i + 1) / count), (u[0], (i + 1) / count)))

    def build(self, name):
        objects = []
        for kind, (verts, faces, first, second) in (('solid', self.solid), ('sheets', self.sheets)):
            if not verts:
                continue
            me = bpy.data.meshes.new(kind)
            me.from_pydata(verts, [], faces)
            for layer, uvs in (('UVMap', first), ('Detail', second)):
                me.uv_layers.new(name=layer).data.foreach_set('uv', [c for uv in uvs for c in uv])
            ob = bpy.data.objects.new(kind, me)
            bpy.context.collection.objects.link(ob)
            bpy.ops.object.select_all(action='DESELECT')
            ob.select_set(True)
            bpy.context.view_layer.objects.active = ob
            if kind == 'solid':
                bpy.ops.object.mode_set(mode='EDIT')
                bpy.ops.mesh.select_all(action='SELECT')
                bpy.ops.mesh.remove_doubles(threshold=.0005)
                bpy.ops.object.mode_set(mode='OBJECT')
                bpy.ops.object.shade_smooth_by_angle(angle=math.radians(50))
            objects.append(ob)
        for ob in objects:
            ob.select_set(True)
        bpy.context.view_layer.objects.active = objects[0]
        bpy.ops.object.join()
        objects[0].name = objects[0].data.name = name
        return objects[0]


def on_deck(p):
    return (p.x + 16) / 16, (p.y + 16) / 16


def on_slab(p):
    return (p.x + 50) / 20, (p.y + 50) / 20


def on_wall(p):
    return (p.x + p.y + 16) / 16, (p.z - 1) / 16


def block(m, detailed):
    """The concrete. `detailed` is the near one, with a hole."""
    marks = {'detail': on_deck} if detailed else {}
    wall_marks = {'detail': on_wall} if detailed else {}
    slab_marks = {'detail': on_slab} if detailed else {}
    top = 'deck' if detailed else 'slab'
    s, t, b = SLAB, SLAB_TOP, BLOCK
    m.face([(-s, -s, t), (s, -s, t), (s, s, t), (-s, s, t)], 'slab', **slab_marks)
    for turn in range(4):
        q = Matrix.Rotation(turn * math.pi / 2, 3, 'Z')
        m.face([q @ Vector(p) for p in ((-s, -s, -FOUNDATION), (s, -s, -FOUNDATION), (s, -s, t), (-s, -s, t))], 'slab',
               [(0, .01), (1, .01), (1, 0), (0, 0)])
        if detailed:  # A square hole, which the ring covers and makes round.
            m.face([q @ Vector(p) for p in ((-b, -b, DECK), (b, -b, DECK), (HOLE, -HOLE, DECK), (-HOLE, -HOLE, DECK))], top, **marks)
    if not detailed:
        m.face([(-b, -b, DECK), (b, -b, DECK), (b, b, DECK), (-b, b, DECK)], top)
    c, u = TRENCH, UNDER
    for w in (-1, 1):
        turned_about = lambda *points: [(w * x, w * y, z) for x, y, z in points]
        # Each picture shows one side, and does for the one across too.
        seen = lambda tile, points: [m.atlas.tiles[tile].project(p) for p in points]
        outer = ((b, -b, t), (b, b, t), (b, b, DECK), (b, -b, DECK))
        m.face(turned_about(*outer), 'wall', seen('wall', outer), **wall_marks)
        for pier in (((c, b, t), (c, b, DECK), (b, b, DECK), (b, b, t)), ((-b, b, t), (-b, b, DECK), (-c, b, DECK), (-c, b, t)),
                     ((-c, b, u), (-c, b, DECK), (c, b, DECK), (c, b, u))):
            m.face(turned_about(*pier), 'end', seen('end', pier), **wall_marks)
        inner = ((-c, -b, t), (-c, b, t), (-c, b, u), (-c, -b, u))
        m.face(turned_about(*inner), 'trench', seen('trench', inner), **wall_marks)
    if detailed:
        for way in (-1, 1):
            m.face([(way * x, way * y, u) for x, y in ((-c, b), (c, b), (c, HOLE), (-c, HOLE))], 'ceiling', ((0, 0), (1, 0), (1, 1), (0, 1)), **marks)
    else:
        m.face([(-c, b, u), (c, b, u), (c, -b, u), (-c, -b, u)], 'trench', ((.4, .8), (.6, .8), (.6, 1), (.4, 1)))
    ys = (0, 1.2, 2.6, 4.6, 7.5) if detailed else (0, 2.6, 7.5)
    for w in (-1, 1):
        for y0, y1 in zip(ys, ys[1:]):
            points = ((-c, y1, deflector_height(y1)), (-c, y0, deflector_height(y0)), (c, y0, deflector_height(y0)), (c, y1, deflector_height(y1)))
            m.face([(w * x, w * y, z) for x, y, z in points][::-1], 'deflector', [m.atlas.tiles['deflector'].project(p) for p in points][::-1])


def launch_ring(m):
    sides = 32
    turn = lambda k, r, z: (r * math.cos(TAU * k / sides), r * math.sin(TAU * k / sides), z)
    for k in range(sides):
        a, b = k % 4 / 4, (k % 4 + 1) / 4
        m.face([turn(k, HOLE, DECK + .1), turn(k, RING, DECK + .1), turn(k + 1, RING, DECK + .1), turn(k + 1, HOLE, DECK + .1)], 'ring', ((a, 0), (a, 1), (b, 1), (b, 0)))
        m.face([turn(k, RING, DECK), turn(k + 1, RING, DECK), turn(k + 1, RING, DECK + .1), turn(k, RING, DECK + .1)], 'ring', ((a, .6), (b, .6), (b, .65), (a, .65)))
        if k % 2 == 0:
            m.face([turn(k + 2, HOLE, UNDER), turn(k, HOLE, UNDER), turn(k, HOLE, DECK + .1), turn(k + 2, HOLE, DECK + .1)], 'burnt', ((0, 0), (.3, 0), (.3, .5), (0, .5)))
    # What the bell stands over.
    for way in (X, Y):
        m.beam(way * -1.5 + Z * (DECK - .2), way * 1.5 + Z * (DECK - .2), .2, 'burnt', .34, 9)
    # Water, to drown the noise.
    m.tube([turn(k * 32 / 20, CLEAR - .12, DECK + .25) for k in range(20)], .11, 4, 'gray', closed=True)
    # Arms that have let go and lean back.
    for k in range(4):
        q = Matrix.Rotation(k * math.pi / 2, 4, 'Z')
        m.box(q @ Vector((6.2, 0, DECK + .35)), (1.5, 1.3, .7), 'hazardblock', q)
        m.beam(q @ Vector((6.2, 0, DECK + .5)), q @ Vector((7.3, 0, DECK + 3)), .5, 'yellow', .34, 4)
        m.box(q @ Vector((7.15, 0, DECK + 3.05)), (1., .6, .45), 'yellow', q @ Matrix.Rotation(-.4, 4, 'Y'), under=True)
        m.beam(q @ Vector((7.9, 0, DECK)), q @ Vector((7., 0, DECK + 2.1)), .16, 'gray')


def tower(m):
    at = lambda x, y, z=0.: TOWER + Vector((x, y, z))
    corners = [(-LEG, -LEG), (LEG, -LEG), (LEG, LEG), (-LEG, LEG)]
    for i, a in enumerate(corners):
        b = corners[(i + 1) % 4]
        for level in range(BAYS):
            z = level * BAY
            m.beam(at(*a, z), at(*a, z + BAY), .4)
            m.beam(at(*a, z + BAY), at(*b, z + BAY), .24)
            m.beam(at(*a, z), at(*b, z + BAY), .15)
            m.beam(at(*b, z), at(*a, z + BAY), .15)
    for level in range(1, BAYS + 1):
        z = level * BAY + .14
        m.sheet([at(-LEG, -LEG, z), at(LEG + .8, -LEG, z), at(LEG + .8, LEG, z), at(-LEG, LEG, z)], 'grating')
        for a, b in (((LEG + .8, LEG), (-LEG, LEG)), ((-LEG, -LEG), (LEG + .8, -LEG)), ((LEG + .8, -LEG), (LEG + .8, LEG))):
            m.sheet([at(*a, z), at(*b, z), at(*b, z + 1.1), at(*a, z + 1.1)], 'rail', ((0, 0), (.65, 0), (.65, 1), (0, 1)))
    for level in range(BAYS):
        z, way = level * BAY, 1 if level % 2 else -1
        for x in (-1.5, -.6):
            m.sheet([at(x, way * 2.1, z + .1), at(x, -way * 2.1, z + BAY + .1), at(x, -way * 2.1, z + BAY + 1.3), at(x, way * 2.1, z + 1.3)], 'flight')
        m.sheet([at(-1.5, way * 2.1, z + .2), at(-.6, way * 2.1, z + .2), at(-.6, -way * 2.1, z + BAY + .2), at(-1.5, -way * 2.1, z + BAY + .2)], 'ladder')
        m.sheet([at(-LEG - .25, 1.2, z), at(-LEG - .25, .4, z), at(-LEG - .25, .4, z + BAY), at(-LEG - .25, 1.2, z + BAY)], 'ladder')
    for y, paint in ((-1.9, 'cream'), (-1.55, 'gray'), (-1.2, 'burnt')):
        m.tube([at(LEG + .3, y, 0), at(LEG + .3, y, BAY * BAYS - 1)], .13, 5, paint)
    # Arms swung aside, off the way up.
    for z, side, length, aside in ((8.6, -1, 6, .3), (15.6, -1, 6.5, .3), (20.6, 1, 6, .35)):
        start = at(LEG + .3, side * LEG, z)
        way = Vector((aside, side, 0)).normalized()
        across = way.cross(Z) * .55
        end = start + way * length
        for s in (-across, across):
            m.sheet([start + s, end + s, end + s + Z * 1.25, start + s + Z * 1.25], 'truss')
        m.sheet([start - across, end - across, end + across, start + across], 'truss')
        if side < 0:
            m.tube([start + Z * 1.4, start + way * length * .5 + Z * .9, end + Z * 1.5, end + way * .5 - Z * .2, end + way * .45 - Z * 1.8], .11, 5, 'burnt')
            m.box(end + Z * .7, (1., .3, 1.1), 'gray', Matrix.Rotation(math.atan2(way.y, way.x) + math.pi / 2, 4, 'Z'), under=True)
        else:
            m.box(end + way * .9 + Z * 1.1, (2.5, 2.5, 2.5), 'cabin', Matrix.Rotation(math.atan2(way.y, way.x), 4, 'Z'), under=True)
    # A crane on top, turned away, and the lightning rod.
    top = at(0, 0, BAY * BAYS)
    m.beam(top + Z * .2, top + Z * 3.4, .5)
    a, b = top + Vector((0, -2.6, 3.4)), top + Vector((0, 7.5, 3.4))
    for s in (-X * .45, X * .45):
        m.sheet([a + s, b + s, b + s + Z * .9, a + s + Z * .9], 'truss')
    m.sheet([a - X * .45, b - X * .45, b + X * .45, a + X * .45], 'truss')
    m.box(a + Z * .5, (1.3, 1.3, 1.2), 'gray', under=True)
    m.tube([b - Y * .6, b - Y * .6 - Z * 3.5], .04, 3, 'burnt')
    m.tube([top + Vector((-LEG, LEG, 0)), top + Vector((-LEG, LEG, 8))], [.12, .03], 4, 'gray')
    m.box(top + Vector((-LEG, LEG, 2)), (.5, .5, .6), 'red')


def around(m):
    """What stands about the block."""
    for turn in range(4):
        q = Matrix.Rotation(turn * math.pi / 2, 3, 'Z')
        for k in range(4):
            a, b = -BLOCK + k * 8, -BLOCK + k * 8 + 8
            e, z = -BLOCK, DECK
            put = lambda *points: [q @ Vector(p) for p in points]
            m.face(put((a, e - .06, z - .22), (b, e - .06, z - .22), (b, e - .06, z + .2), (a, e - .06, z + .2)), 'hazard', ((0, 0), (1, 0), (1, 1), (0, 1)))
            m.face(put((a, e - .06, z + .2), (b, e - .06, z + .2), (b, e + .3, z + .2), (a, e + .3, z + .2)), 'hazard', ((0, 0), (1, 0), (1, 1), (0, 1)))
            m.face(put((b, e + .3, z), (a, e + .3, z), (a, e + .3, z + .2), (b, e + .3, z + .2)), 'hazard', ((1, 0), (0, 0), (0, 1), (1, 1)))
            m.sheet(put((a, e + .12, z + .2), (b, e + .12, z + .2), (b, e + .12, z + 1.3), (a, e + .12, z + 1.3)), 'rail')
    # Stairs along the east wall.
    x0, x1, low, high = BLOCK, BLOCK + 1.6, -14, -1
    m.face([(x1, low, 1), (x1, high, 9), (x0, high, 9), (x0, low, 1)], 'treads', ((0, 0), (1, 0), (1, 1), (0, 1)))
    m.face([(x1, high, 9), (x1, high + 2, 9), (x0, high + 2, 9), (x0, high, 9)], 'treads', ((0, 0), (.15, 0), (.15, 1), (0, 1)))
    m.face([(x1, low, 1), (x1, high, 1), (x1, high, 9)], 'wall', detail=on_wall)
    m.face([(x1, high, 1), (x1, high + 2, 1), (x1, high + 2, 9), (x1, high, 9)], 'wall', detail=on_wall)
    m.face([(x1, high + 2, 1), (x0, high + 2, 1), (x0, high + 2, 9), (x1, high + 2, 9)], 'end', ((.9, 0), (1, 0), (1, 1), (.9, 1)))
    for k in range(2):
        y0, y1 = (low + 6.5 * (k + e) for e in (0, 1))
        z0, z1 = (1 + 4 * (k + e) for e in (0, 1))
        m.sheet([(x1 - .05, y0, z0), (x1 - .05, y1, z1), (x1 - .05, y1, z1 + 1.15), (x1 - .05, y0, z0 + 1.15)], 'rail')
    # Floodlights.
    for x, y in MASTS:
        half, z = .5, 17.5
        for q in (Matrix.Rotation(turn * math.pi / 2, 3, 'Z') for turn in range(4)):
            for low in (1, 9.25):
                m.sheet([Vector((x, y, 0)) + q @ Vector(p) for p in ((-half, -half, low), (half, -half, low), (half, -half, low + 8.25), (-half, -half, low + 8.25))], 'mast')
        aim = Matrix.Rotation(math.atan2(-y, -x) + math.pi / 2, 4, 'Z') @ Matrix.Rotation(.35, 4, 'X')
        m.box(Vector((x, y, z + .9)), (3.4, .5, 2.2), 'gray', aim, under=True, front='lamps')
    # Oxygen, with its line to the tower.
    t, r = TANK, TANK_RADIUS
    bulge = ((-6.6, .02), (-6.3, 1.1), (-5.5, r), (-1.8, r), (1.8, r), (5.5, r), (6.3, 1.1), (6.6, .02))
    m.tube([t + Y * y for y, _ in bulge], [r for _, r in bulge], 12, 'cream')
    for y in (-3.6, 3.6):
        m.box(t + Vector((0, y, -1.9)), (3.4, .7, 2.2), 'pier')
    m.tube([t + Vector((0, 6.3, -.6)), t + Vector((0, 8.5, -.6)), (-33, -9.5, 1.5), (-16.6, -9.5, 1.5), (-16.6, -9.5, 9.5), (-13.2, -9.5, 9.5), (-13.2, -2, 9.5)], .2, 5, 'cream')
    m.box(t + Vector((-5, -2, -1.6)), (3, 4, 2.8), 'hut', front='hut')
    m.box((-12.5, 11.5, DECK + 1.25), (3, 4, 2.5), 'hut')
    m.box((12, 12, DECK + .7), (2, 3, 1.4), 'hut')


def near_tiles():
    s, b, t = 2 * SLAB, 2 * BLOCK, SLAB_TOP
    lay = lambda name, pixels, size, clear=False, x=0., y=0., site=None: Tile(
        name, pixels, (SITES[site or name][0] + x, SITES[site or name][1] + y, 0), X, Y, size, clear=clear)
    return [
        Tile('deck', (560, 560), (-BLOCK, -BLOCK, DECK), X, Y, (b, b), .15, 9),
        Tile('slab', (384, 384), (-SLAB, -SLAB, t), X, Y, (s, s), .3, 2),
        Tile('wall', (448, 112), (BLOCK, -BLOCK, t), Y, Z, (b, DECK - t), .8, 2),
        Tile('end', (448, 112), (BLOCK, BLOCK, t), -X, Z, (b, DECK - t), .4, 2),
        Tile('trench', (256, 56), (-TRENCH, BLOCK, t), -Y, Z, (b, UNDER - t), .4, 2, lift=4),
        Tile('ceiling', (80, 96), (-TRENCH, BLOCK, UNDER), X, -Y, (2 * TRENCH, BLOCK - HOLE), .1, 2, lift=4),
        Tile('deflector', (112, 96), (-TRENCH, 0, UNDER - .3), X, Y, (2 * TRENCH, 7.5), .1, 8, lift=3.3),
        lay('ring', (144, 144), (RING_STEP, RING - HOLE)),
        lay('hazard', (256, 16), (8, .3)),
        lay('hazardblock', (48, 32), (1.5, .55), site='hazard', y=-.12),
        lay('rail', (256, 40), (8, 1.1), True),
        lay('red', (256, 20), (5, .4)),
        lay('gray', (256, 20), (5, .4)),
        lay('yellow', (128, 20), (4, .5)),
        lay('grating', (144, 144), (4.8, 4.8), True),
        lay('ladder', (32, 224), (.8, 5), True),
        lay('flight', (192, 40), (6.6, 1.2), True),
        lay('truss', (224, 48), (6, 1.3), True),
        lay('mast', (32, 256), (1, 9), True),
        lay('lamps', (72, 48), (3, 2)),
        lay('cream', (128, 128), (6, 6)),
        lay('burnt', (64, 64), (4, 4)),
        lay('hut', (80, 80), (2.5, 2.5)),
        lay('cabin', (80, 80), (2.5, 2.5)),
        lay('treads', (192, 24), (9, 1.6)),
        Tile('pier', (32, 32), (BLOCK, -4, 2), Y, Z, (2, 2), .1, 2),
    ]


def far_tiles():
    b, t = 2 * BLOCK, SLAB_TOP
    tall = BAY * BAYS + 1.3
    mast = Vector((*MASTS[0], t))
    way = Vector((1, -1, 0)).normalized()
    return [
        Tile('slab', (320, 320), (-SLAB, -SLAB, DECK), X, Y, (2 * SLAB, 2 * SLAB), .28, 9),
        Tile('wall', (128, 32), (BLOCK, -BLOCK, t), Y, Z, (b, DECK - t), 3, 2),
        Tile('end', (128, 32), (BLOCK, BLOCK, t), -X, Z, (b, DECK - t), .4, 2),
        Tile('trench', (64, 16), (-TRENCH, BLOCK, t), -Y, Z, (b, UNDER - t), .4, 2),
        Tile('deflector', (32, 32), (-TRENCH, 0, UNDER - .3), X, Y, (2 * TRENCH, 7.5), .1, 8),
        Tile('tower-east', (48, 320), (TOWER.x + LEG + .2, -LEG - .2, DECK), Y, Z, (2 * LEG + .4, tall), 1, 1.5, True),
        Tile('tower-south', (48, 320), (TOWER.x - LEG - .2, -LEG - .2, DECK), X, Z, (2 * LEG + .4, tall), 1, 1.5, True),
        Tile('mast', (40, 224), mast - way * 1.8, way, Z, (3.6, 19), 3, 3, True),
        Tile('red', (24, 24), (SITES['truss'][0], SITES['truss'][1] + 10, 0), X, Y, (5, 5)),
        Tile('arm', (64, 24), (SITES['truss'][0], 0, 0), X, Y, (6, 1.3), clear=True),
        Tile('tank', (64, 24), TANK + Vector((2, -6.6, -2)), Y, Z, (13.2, 4), 1, 3),
        Tile('cream', (16, 16), TANK + Vector((2, -1, -.5)), Y, Z, (2, 1), 1, 3),
        Tile('hut', (24, 24), (-14, 13.5, DECK), -Y, Z, (4, 2.5), .5, 3),
    ]


def far_pad(m):
    block(m, False)
    l = LEG + .2
    square = ((0, 0), (1, 0), (1, 1), (0, 1))
    z0, z1 = DECK, DECK + BAY * BAYS + 1.3
    for a, b, tile in (((l, -l), (l, l), 'tower-east'), ((-l, l), (-l, -l), 'tower-east'), ((-l, -l), (l, -l), 'tower-south'), ((l, l), (-l, l), 'tower-south')):
        m.sheet([(TOWER.x + a[0], a[1], z0), (TOWER.x + b[0], b[1], z0), (TOWER.x + b[0], b[1], z1), (TOWER.x + a[0], a[1], z1)], tile, square)
    for z, side, length, aside in ((8.6, -1, 6, .3), (15.6, -1, 6.5, .3), (20.6, 1, 6, .35)):
        start = TOWER + Vector((LEG + .3, side * LEG, z))
        end = start + Vector((aside, side, 0)).normalized() * length
        m.sheet([start, end, end + Z * 1.25, start + Z * 1.25], 'arm')
        if side > 0:
            m.box(end + Vector((.3, .8, 1.1)), (2.5, 2.5, 2.5), 'cream', under=True)
    top = TOWER + Z * (BAY * BAYS)
    # The pictures of lattice thin out to nothing from afar. These do not, so they hold the shape and the color.
    for x, y in ((-LEG, -LEG), (LEG, -LEG), (LEG, LEG), (-LEG, LEG)):
        m.beam(TOWER + Vector((x, y, 0)), top + Vector((x, y, 0)), .6, 'red')
    for level in range(1, BAYS + 1):
        m.box(TOWER + Z * level * BAY, (2 * LEG, 2 * LEG, .4), 'red', under=True)
    m.beam(top, top + Z * 3.4, .5, 'red')
    m.beam(top + Vector((0, -2.6, 3.8)), top + Vector((0, 7.5, 3.8)), .8, 'red')
    for x, y in MASTS:
        aim = math.atan2(-y, -x)
        for turn in (0, math.pi / 2):
            across = Vector((math.cos(aim + turn), math.sin(aim + turn), 0)) * 1.8
            foot = Vector((x, y, SLAB_TOP))
            m.sheet([foot - across, foot + across, foot + across + Z * 19, foot - across + Z * 19], 'mast')
    r = TANK_RADIUS
    m.tube([TANK + Y * y for y in (-6.5, -5.5, 5.5, 6.5)], [.3, r, r, .3], 6, 'tank')
    m.box((-12.5, 11.5, DECK + 1.25), (3, 4, 2.5), 'hut')


# --- Building and export

def dress(ob, atlas, detail):
    """The material, for the file."""
    mat = bpy.data.materials.new(ob.name)
    mat.use_nodes = True
    mat.use_backface_culling = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    shader = next(n for n in nodes if n.type == 'BSDF_PRINCIPLED')
    shader.inputs['Roughness'].default_value, shader.inputs['Metallic'].default_value = .9, 0
    color = nodes.new('ShaderNodeTexImage')
    color.image = atlas.image
    links.new(color.outputs[0], shader.inputs['Base Color'])
    cut = nodes.new('ShaderNodeMath')
    cut.operation = 'GREATER_THAN'
    cut.inputs[1].default_value = .5
    links.new(color.outputs[1], cut.inputs[0])
    links.new(cut.outputs[0], shader.inputs['Alpha'])
    if detail:
        # glTF's place for shade with a layout of its own.
        group = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
        group.interface.new_socket('Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
        extra = nodes.new('ShaderNodeGroup')
        extra.node_tree = group
        layout = nodes.new('ShaderNodeUVMap')
        layout.uv_map = 'Detail'
        over = nodes.new('ShaderNodeTexImage')
        over.image = detail
        links.new(layout.outputs[0], over.inputs[0])
        split = nodes.new('ShaderNodeSeparateColor')
        links.new(over.outputs[0], split.inputs[0])
        links.new(split.outputs[0], extra.inputs[0])
    ob.data.materials.clear()
    ob.data.materials.append(mat)


def glowing(ob, atlas, detail):
    """Its own colors without any light, for the pictures the far pad wears."""
    mat = bpy.data.materials.new('glowing')
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()
    color, over, layout = nodes.new('ShaderNodeTexImage'), nodes.new('ShaderNodeTexImage'), nodes.new('ShaderNodeUVMap')
    color.image, over.image, layout.uv_map = atlas.image, detail, 'Detail'
    links.new(layout.outputs[0], over.inputs[0])
    both = nodes.new('ShaderNodeVectorMath')
    both.operation = 'MULTIPLY'
    links.new(color.outputs[0], both.inputs[0])
    links.new(over.outputs[0], both.inputs[1])
    glow, clear, mix, out = (nodes.new(f'ShaderNode{kind}') for kind in ('Emission', 'BsdfTransparent', 'MixShader', 'OutputMaterial'))
    links.new(both.outputs[0], glow.inputs[0])
    links.new(color.outputs[1], mix.inputs[0])
    links.new(clear.outputs[0], mix.inputs[1])
    links.new(glow.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], out.inputs[0])
    ob.data.materials.clear()
    ob.data.materials.append(mat)


def export(ob, folder):
    bpy.ops.object.select_all(action='DESELECT')
    ob.select_set(True)
    path = os.path.join(folder, f'{ob.name}.glb')
    # +Z up, like the parts.
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=False, use_selection=True, export_image_format='WEBP', export_image_quality=82)
    print('BUILT', ob.name, sum(len(p.vertices) - 2 for p in ob.data.polygons), 'triangles,', round(os.path.getsize(path) / 1e6, 3), 'MB')


def clear_scene():
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob)
    kit._shapes.clear()


def main(folder):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    kit.use_gpu(scene)
    scene.cycles.use_denoising = False
    scene.render.film_transparent = True
    scene.render.image_settings.file_format, scene.render.image_settings.color_mode = 'PNG', 'RGBA'
    scene.world = bpy.data.worlds.new('sky')
    scene.world.use_nodes = True
    sky = next(n for n in scene.world.node_tree.nodes if n.type == 'BACKGROUND')
    sky.inputs[0].default_value, sky.inputs[1].default_value = (1, 1, 1, 1), 1

    full_concrete()
    full_pieces()
    atlas = Atlas('pad-color', 1024, near_tiles(), 128)
    side = 1024
    square = Tile('detail', (side, side), (*SITES['detail'], 0), X, Y, (16, 16))
    # No gutter: it repeats.
    picture = photograph(square, 64, 'Raw')[GUTTER:-GUTTER, GUTTER:-GUTTER]
    picture[..., 3] = 1
    detail = bpy.data.images.new('pad-detail', side, side)
    detail.colorspace_settings.name = 'Non-Color'
    detail.pixels.foreach_set(picture.ravel())
    detail.update()
    detail.pack()
    # What is not concrete takes one even spot of it, as bright as the whole.
    blocks = picture[..., 0].reshape(side // 16, 16, side // 16, 16)
    odd = np.abs(blocks.mean((1, 3)) - picture[..., 0].mean()) + blocks.std((1, 3))
    row, column = np.unravel_index(odd.argmin(), odd.shape)
    plain = ((column + .5) * 16 / side, (row + .5) * 16 / side)
    print('ATLAS', atlas.spots, 'mean detail', picture[..., 0].mean(), 'plain', plain)

    clear_scene()
    near = Model(atlas, plain)
    block(near, True)
    launch_ring(near)
    tower(near)
    around(near)
    # Nothing may stand where the widest craft does, or climbs.
    low = [v for v in near.solid[0] + near.sheets[0] if v.z > DECK + .15 and math.hypot(v.x, v.y) < CLEAR - .25]
    assert not low, low[:3]
    ob = near.build('launch-pad')

    glowing(ob, atlas, detail)
    # The truss of an arm, straight.
    spare = Model(atlas, plain)
    spot = Vector((*SITES['truss'], 0))
    spare.sheet([spot, spot + X * 6, spot + X * 6 + Y * 1.3, spot + Y * 1.3], 'truss')
    spare.sheet([spot + Y * 10, spot + X * 5 + Y * 10, spot + X * 5 + Y * 15, spot + Y * 15], 'red')
    extra = spare.build('spare')
    extra.data.materials.append(ob.data.materials[0])
    far_atlas = Atlas('pad-far-color', 512, far_tiles(), 64)
    bpy.data.objects.remove(extra)
    far = Model(far_atlas)
    far_pad(far)
    small = far.build('launch-pad-far')
    small.data.uv_layers.remove(small.data.uv_layers['Detail'])
    dress(small, far_atlas, None)
    dress(ob, atlas, detail)
    export(ob, folder)
    export(small, folder)


if __name__ == '__main__':
    extra_args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    main(extra_args[0] if extra_args else os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../public/models'))
