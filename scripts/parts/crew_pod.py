"""Crew pod for one, 1.9 m wide. After the Mercury capsule.

Its window looks to -Y and its hatch to +X. Between them, and opposite, are the markings."""
import math

import bmesh
import bpy
import kit
from kit import TAU, Matrix, Vector, bolts, material, paint, ring, turned, worn_metal

LENGTH, RADIUS, TEXTURE = 2.9, .95, 1024
SHARP = ('color',)
TOP, BODY = .4, .47
STEP_Z, CONE_Z, RIM_Z = -.24, -1.15, -2.72
WALL = [(BODY, STEP_Z), (BODY, CONE_Z), (.935, RIM_Z)]
COLUMNS = 16
ROWS = ((CONE_Z, -1.62, 3), (-1.62, -2.16, 4), (-2.16, RIM_Z, 5))  # Of shingles: top, bottom, ridges on each.
HATCH_Z, HATCH_HIGH, HATCH_WIDE = -1.89, .42, TAU / COLUMNS  # Halves; its width is an angle, so it narrows upwards.
WINDOW_Z = -1.86
# The cone's textures are cut between window, hatch and markings. Two sides of 28, to keep the corners of all rings in line.
TURN = Matrix.Rotation(TAU * 2 / 28, 4, 'Z')
SLATE = (.057, .066, .086)


def on_wall(angle, z):
    """Places a shape on the wall: Z out of it, Y up along it."""
    (r0, z0), (r1, z1) = WALL[:2] if z > CONE_Z else WALL[1:]
    out = Vector((z0 - z1, 0, r1 - r0)).normalized()
    up = Vector((-out.z, 0, out.x))
    turn = Matrix.Rotation(angle, 4, 'Z')
    place = Matrix((Vector((0, 1, 0)), up, out)).transposed().to_4x4()
    return turn @ Matrix.Translation((r0 + (r1 - r0) * (z0 - z) / (z0 - z1), 0, z)) @ place


# --- Materials

def around(n):
    return n.math('ARCTAN2', n.y, n.x)


def rounded_box(n, x, y, wide, high, corner):
    """Distance to the edge of a rectangle, below 0 inside."""
    a, b = (n.math('ADD', n.math('ABSOLUTE', v), corner - half) for v, half in ((x, wide), (y, high)))
    outside = n.math('SQRT', n.math('ADD', *(n.math('POWER', n.math('MAXIMUM', v, 0), 2) for v in (a, b))))
    return n.math('SUBTRACT', n.math('ADD', outside, n.math('MINIMUM', n.math('MAXIMUM', a, b), 0)), corner)


def tone(n, color, by):
    """A colour times a number."""
    return n.node('ShaderNodeVectorMath', color, n.node('ShaderNodeCombineXYZ', by, by, by).outputs[0], operation='MULTIPLY').outputs[0]


def shingles(n):
    """Height of the corrugated shingles and the hatch, how light they are, and how bare."""
    angle = around(n)
    column = n.math('DIVIDE', angle, TAU / COLUMNS)
    across = n.math('MULTIPLY_ADD', n.math('FRACT', column), 1.2, -.1, clamp=True)
    out = n.math('SQRT', n.math('ADD', n.math('MULTIPLY', n.x, n.x), n.math('MULTIPLY', n.y, n.y)))
    gap = n.math('MULTIPLY', n.math('PINGPONG', column, .5), n.math('MULTIPLY', out, TAU / COLUMNS))
    ridges, row = 0, 0
    for top, bottom, count in ROWS:
        wave = n.math('MULTIPLY_ADD', n.math('COSINE', n.math('MULTIPLY', across, TAU * count)), -.5, .5)
        ends = n.math('MULTIPLY', n.span(n.z, top - .03, top - .08), n.span(n.z, bottom + .03, bottom + .08))
        ridges = n.math('ADD', ridges, n.math('MULTIPLY', wave, ends))
        gap = n.math('MINIMUM', gap, n.math('ABSOLUTE', n.math('SUBTRACT', n.z, bottom)))
        row = n.math('ADD', row, n.math('LESS_THAN', n.z, bottom))
    hatch = rounded_box(n, n.math('MULTIPLY', angle, .7), n.math('SUBTRACT', n.z, HATCH_Z), HATCH_WIDE * .7, HATCH_HIGH, .07)
    window = rounded_box(n, n.math('MULTIPLY', n.math('ADD', angle, TAU / 4), .7), n.math('SUBTRACT', n.z, WINDOW_Z), .235, .3, .05)
    # Smooth plates hold the window and make the edge of the hatch.
    smooth = n.math('MAXIMUM', n.span(window, .01, 0), n.math('MULTIPLY', n.span(hatch, .03, .02), n.span(hatch, -.11, -.1)))
    ridges = n.math('MULTIPLY', ridges, n.math('SUBTRACT', 1, smooth))
    gap = n.math('ADD', gap, n.math('MAXIMUM', n.span(window, .02, .01), n.span(hatch, .03, .02)))
    gap = n.math('MINIMUM', gap, n.math('MINIMUM', n.math('ABSOLUTE', hatch), n.math('ABSOLUTE', window)))
    gap = n.span(gap, .013, .004)
    each = n.node('ShaderNodeTexWhiteNoise', n.node('ShaderNodeCombineXYZ', n.math('FLOOR', column), row, 0.).outputs[0]).outputs[0]
    light = n.math('ADD', n.math('MULTIPLY_ADD', ridges, .6, .72), n.math('MULTIPLY_ADD', each, .36, -.12))
    light = n.math('MULTIPLY', light, n.math('MULTIPLY_ADD', gap, -.65, 1))
    worn = n.math('MULTIPLY', n.span(ridges, .6, 1.), n.span(n.noise(9., 5., (1., 1., .4)), .55, .75, 0., .45))
    return n.math('MULTIPLY_ADD', ridges, .011, n.math('MULTIPLY', gap, -.007)), light, worn


@material
def shingle(n):
    """Dark slate, browned here and there by heat."""
    height, light, worn = shingles(n)
    burnt = n.span(n.math('ADD', n.noise(3., 4., (1., 1., .35)), n.math('MULTIPLY', n.z, -.08)), .62, .85, 0., .55)
    return paint(n, tone(n, n.mix(burnt, SLATE, (.1, .074, .06)), light), (.25, .26, .28), .46, .74, worn, height)


def marking(n, color):
    """Old paint on the shingles. Its relief is theirs."""
    _, light, _ = shingles(n)
    gone = n.math('MAXIMUM', n.span(n.noise(28., 6.), .57, .66), n.span(n.noise(4., 5., (1., 1., .3)), .5, .8, .08, .6))
    # Letters are laid one over the other, from wide and faint to narrow and full, as a bake does not soften edges.
    faint = n.math('SUBTRACT', 1, n.node('ShaderNodeSeparateXYZ', n.node('ShaderNodeTexCoord').outputs['UV']).outputs[0])
    gone = n.math('MAXIMUM', gone, faint)
    return n.done(n.mix(gone, tone(n, color, n.math('MULTIPLY_ADD', light, .35, .6)), tone(n, SLATE, light)), .6, 0.)


@material
def letters(n):
    return marking(n, (.68, .66, .58))


@material
def orange(n):
    return marking(n, (.62, .17, .035))


@material
def rust(n):
    return marking(n, (.38, .05, .022))


@material
def mustard(n):
    return marking(n, (.66, .36, .05))


@material
def plates(n):
    """The parachute section: smooth plates, somewhat lighter than the cone."""
    angle = around(n)
    gap = n.math('MULTIPLY', n.math('PINGPONG', n.math('ADD', angle, TAU / 16), TAU / 16), BODY)
    for z in (-.55, -.86):
        gap = n.math('MINIMUM', gap, n.math('ABSOLUTE', n.math('SUBTRACT', n.z, z)))
    gap = n.span(gap, .012, .003)
    column = n.math('FLOOR', n.math('ADD', n.math('DIVIDE', angle, TAU / 8), .5))
    row = n.math('ADD', n.math('GREATER_THAN', n.z, -.55), n.math('GREATER_THAN', n.z, -.86))
    each = n.node('ShaderNodeTexWhiteNoise', n.node('ShaderNodeCombineXYZ', column, row, 3.).outputs[0]).outputs[0]
    light = n.math('MULTIPLY', n.math('MULTIPLY_ADD', each, .4, .85), n.math('MULTIPLY_ADD', gap, -.65, 1))
    return paint(n, tone(n, (.085, .095, .115), light), (.28, .29, .3), .42, .74, height=n.math('MULTIPLY', gap, -.006))


@material
def cap(n):
    return paint(n, (.5, .48, .42), (.42, .42, .41), .5, .68)


@material
def titanium(n):
    color, rough = worn_metal(n, (.42, .40, .37), (.27, .24, .21), .42, scale=5.)
    return n.done(color, rough, .9)


@material
def glass(n):
    """Dark, with something of the sky in it."""
    sky = n.span(n.math('ADD', n.z, n.math('MULTIPLY', n.x, .7)), WINDOW_Z - .2, WINDOW_Z + .25)
    return n.done(n.mix(sky, (.015, .024, .034), (.07, .12, .16)), .1, 0.)


@material
def nozzle(n):
    return n.done((.02, .018, .017), .7, 0.)


@material
def ablator(n):
    """Glass fibre and resin, charred: brown, with black streaks outwards and pale ash."""
    angle, out = around(n), n.math('SQRT', n.math('ADD', n.math('MULTIPLY', n.x, n.x), n.math('MULTIPLY', n.y, n.y)))
    ray = n.node('ShaderNodeCombineXYZ', n.math('MULTIPLY', n.math('COSINE', angle), 2.5), n.math('MULTIPLY', n.math('SINE', angle), 2.5),
                 n.math('MULTIPLY', out, 1.3)).outputs[0]
    streaks = n.node('ShaderNodeTexNoise', ray, None, 3.5, 6.).outputs[0]
    blotches = n.noise(4.5, 6.)
    streaks = n.math('ADD', n.math('MULTIPLY', streaks, n.span(out, .03, .3)), n.math('MULTIPLY', blotches, n.span(out, .3, .03)))
    cracks = n.span(n.node('ShaderNodeTexVoronoi', n.place, None, 9., feature='DISTANCE_TO_EDGE').outputs[0], .05, .0)
    cracks = n.math('MULTIPLY', cracks, n.span(blotches, .42, .58))
    color = n.mix(n.span(streaks, .35, .62), (.085, .05, .032), (.27, .14, .07))
    color = n.mix(n.span(blotches, .5, .72, 0., .75), color, (.07, .045, .034))
    color = n.mix(n.span(n.math('MULTIPLY', streaks, n.noise(11., 5.)), .3, .42, 0., .6), color, (.42, .31, .21))
    color = n.mix(n.span(out, .78, .9, 0., .6), color, (.06, .042, .034))
    color = n.mix(n.math('MULTIPLY', cracks, .7), color, (.03, .02, .016))
    return n.done(color, .88, 0., n.math('SUBTRACT', n.math('MULTIPLY', n.noise(24., 5.), .008), n.math('MULTIPLY', cracks, .006)))


# --- Shapes

def disc(profile, name, sides=96):
    """A turned shape that is laid out as seen from above or below."""
    turned(profile, name, sides=sides)
    me = kit._shapes[-1].data  # Of less interest than the wall, so somewhat less sharp.
    side = 1 if me.polygons[0].normal.z > 0 else -1
    for loop, uv in zip(me.loops, me.uv_layers[0].data):
        x, y, _ = me.vertices[loop.vertex_index].co
        uv.uv = x * .8, y * side * .8


def painted(me, name, angle, z, turn=0, share=1):
    """Lays a flat drawing on the wall."""
    me.transform(Matrix.Rotation(turn, 4, 'Z'))
    bm = bmesh.new()
    bm.from_mesh(me)
    for n in range(-30, 31):  # So that it bends with the wall.
        bmesh.ops.bisect_plane(bm, geom=[*bm.verts, *bm.edges, *bm.faces], plane_co=(n * .02, 0, 0), plane_no=(1, 0, 0))
    radius = on_wall(angle, z).translation.xy.length
    verts = [on_wall(angle + v.co.x / radius, z + v.co.y) @ Vector((0, 0, .004 + .002 * share)) for v in bm.verts]
    bm.verts.index_update()
    faces = [[v.index for v in f.verts] for f in bm.faces]
    kit._add(verts, faces, [(share, 0)] * sum(map(len, faces)), name, Matrix())
    bm.free()


def text(body, size, angle, z, turn=0):
    for share in (.25, .5, .75, 1):
        curve = bpy.data.curves.new(body, 'FONT')
        curve.body, curve.size, curve.offset = body, size, size * .02 + .005 * (.6 - share)
        curve.align_x, curve.align_y = 'CENTER', 'CENTER'
        painted(bpy.data.meshes.new_from_object(bpy.data.objects.new(body, curve)), 'letters', angle, z, turn, share)


def patch(wide, low, high, name, *where):
    me = bpy.data.meshes.new(name)
    me.from_pydata([(-wide / 2, low, 0), (wide / 2, low, 0), (wide / 2, high, 0), (-wide / 2, high, 0)], [], [(0, 1, 2, 3)])
    painted(me, name, *where)


def window():
    at = on_wall(-TAU / 4, WINDOW_Z)

    def outline(more, z):  # Clockwise, narrow at the top.
        return [at @ Vector((x, y, z)) for x, y in ((-.15 - more, -.2 - more), (-.095 - more, .2 + more), (.095 + more, .2 + more), (.15 + more, -.2 - more))]
    wider = 0 if kit.light else .012  # So that no frame gets baked onto the edge of the glass.
    kit._grid([outline(.045, -.04), outline(.04, .026), outline(wider, .026), outline(wider - .01, -.002)], [0, .066, .106, .136], [1.3], 'titanium', Matrix(), 1, 1)
    pane = outline(wider + .004, .008)[::-1]  # Its edges are in the frame.
    kit._add(pane, [(0, 1, 2, 3)], [(p.x, p.z) for p in pane], 'glass', Matrix())


def details():
    """What the light model only has in its textures."""
    for n in range(-2, 3):
        for end in (-1, 1):
            bolts(0, 0, 1, .009, at=on_wall(HATCH_WIDE * .84 * n / 2, HATCH_Z + end * (HATCH_HIGH - .05)))
    for n in range(-3, 4):
        for side in (-1, 1):
            bolts(0, 0, 1, .009, at=on_wall(side * HATCH_WIDE * .84, HATCH_Z + (HATCH_HIGH - .05) * n / 4))
    for side in (-1, 1):
        for n in range(-2, 3):
            bolts(0, 0, 1, .006, at=on_wall(-TAU / 4 + side * .305, WINDOW_Z + n * .12))
    for angle in (0, TAU / 4, TAU / 2, -TAU / 4):
        for side in (-1, 1):
            thruster(angle + side * .13, -.4)
    for side in (-1, 1):
        for end in (-1, 1):
            thruster(side * TAU / 4 + end * .07, -2.5, .8)
    for angle in (-TAU * .131, TAU * .381):
        text('CREW POD', .22, angle, -1.93, -TAU / 4)
        for k, name in enumerate(('rust', 'orange', 'mustard')):
            patch(.28, .05 - k * .07, .105 - k * .07, name, angle, -.72)
    text('04', .34, TAU / 4, -1.9)
    text('04', .2, 0, -.72)
    text('RESCUE', .08, TAU * .122, -1.72)


def thruster(angle, z, size=1):
    turned([(r * size, h * size) for r, h in ((.052, -.02), (.05, .014), (.036, .016), (.03, .004), (.001, .004))][::-1], 'titanium', on_wall(angle, z), 24)
    turned([(.001, .006 * size), (.031 * size, .006 * size)], 'nozzle', on_wall(angle, z), 24)


def build():
    disc([(.002, 0), (TOP, 0)], 'cap')
    turned([(TOP, 0), (.415, -.015), (.42, STEP_Z + .03), (BODY, STEP_Z)], 'cap', TURN, 96, 2)
    turned(WALL[:2], 'plates', TURN, 96, 2)
    turned(WALL[1:], 'shingle', TURN, 96, 4)
    turned([WALL[2], (.95, RIM_Z - .012), (.95, -LENGTH), (.905, -LENGTH), (.885, -2.84)], 'titanium', TURN, 96, 4)
    disc([(.885 - .883 * i / 12, -2.89 + .05 * (1 - i / 12) ** 2) for i in range(13)], 'ablator')
    window()
    if kit.light:
        return
    details()
    ring(TOP - .06, .001, .02, 'titanium', .004)
    ring(.415, -.11, .012, 'titanium', .03, sides=96)
    ring(BODY - .005, STEP_Z - .02, .014, 'titanium', .04, sides=96)
    ring(BODY - .005, CONE_Z, .016, 'titanium', .05, sides=96)
    for n in range(32):
        bolts(0, 0, 1, .009, at=Matrix.Rotation(TAU * (n + .5) / 32, 4, 'Z') @ Matrix.Translation((.95, 0, -2.81)) @ Matrix.Rotation(TAU / 4, 4, 'Y'))


def build_far():
    turned([(.002, 0), (TOP, 0), (BODY, STEP_Z)], 'cap', sides=40)
    turned(WALL[:2], 'plates', sides=40)
    turned(WALL[1:], 'shingle', sides=40)
    turned([WALL[2], (.95, -LENGTH)], 'titanium', sides=40)
    disc([(.95, -LENGTH), (.002, -2.87)], 'ablator', 40)
