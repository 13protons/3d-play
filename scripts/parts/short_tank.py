"""Short tank, 1.9 m wide, for upper stages. Painted and ribbed like the large tank, so they look like one rocket."""
import kit
from kit import TAU, Matrix, box, material, math, paint, ring, rod, turned

LENGTH, RADIUS, TEXTURE = 2.5, .95, 512
REACH = 1.01  # Of the pipe and the cable tunnel on its sides.
SHARP = ('color',)
RIBBED = (-2.02, -1.5)
RIBS = 40


def band(n, low, high):
    """1 between two heights."""
    return n.math('MULTIPLY', n.span(n.z, low - .008, low + .008), n.span(n.z, high + .008, high - .008))


def either(n, first, *rest):
    for share in rest:
        first = n.math('MAXIMUM', first, share)
    return first


def ribs(n, count, height=.03):
    """Relief of half-round ribs that run along the part."""
    wave = n.math('SINE', n.math('MULTIPLY', n.math('ARCTAN2', n.y, n.x), count / 2))
    return n.math('MULTIPLY', n.math('ABSOLUTE', wave), height)


def bare(n):
    return n.mix(n.span(n.noise(3.), .35, .7), (.5, .5, .49), (.34, .34, .33))


def dome(radius, rim, middle, material, up=True, detail=.6, sides=96):
    """The end of a tank. The light one is a fan laid out as seen from above, a fraction of the triangles and texture."""
    if not kit.light:
        arc = [(.002 + (radius - .002) * i / 8, middle + (rim - middle) * (i / 8) ** 2) for i in range(9)]
        turned(arc if up else arc[::-1], material, sides=sides)
        return
    sides = kit._sides(sides)
    verts = [(radius * math.cos(TAU * k / sides), radius * math.sin(TAU * k / sides), rim) for k in range(sides)] + [(0, 0, middle)]
    faces = [(k, (k + 1) % sides, sides)[::1 if up else -1] for k in range(sides)]
    kit._add(verts, faces, [(verts[v][0] * detail, verts[v][1] * detail) for f in faces for v in f], material, Matrix())


def spots(n, count, z, radius, size, phase=.5):
    """1 in round spots on the side, `count` around at one height. Drawn, as small shapes get jagged edges in the baking."""
    half = TAU / count / 2
    turn = n.math('ADD', n.math('ARCTAN2', n.y, n.x), 2 * TAU + half - phase * 2 * half)
    aside = n.math('MULTIPLY', n.math('SUBTRACT', half, n.math('PINGPONG', turn, half)), radius)
    up = n.math('SUBTRACT', n.z, z)
    away = n.math('SQRT', n.math('ADD', n.math('MULTIPLY', aside, aside), n.math('MULTIPLY', up, up)))
    return n.span(away, size + .008, size - .008)


@material
def short_skin(n):
    around = n.math('ARCTAN2', n.y, n.x)
    quarter = n.span(n.math('SINE', n.math('MULTIPLY', around, 2)), -.015, .015)
    black = either(n, n.math('MULTIPLY', quarter, band(n, -1.24, -.34)), band(n, -3, -2.3))
    ribbed = band(n, *RIBBED)
    seams = either(n, n.span(n.math('ABSOLUTE', n.math('ADD', n.z, .79)), .02, 0),
                   n.span(n.math('PINGPONG', n.math('MULTIPLY', around, RADIUS), RADIUS * TAU / 8), .02, 0))
    heads = either(n, spots(n, 36, -.11, RADIUS, .016), spots(n, 36, -2.405, RADIUS, .016))
    smooth = n.math('MULTIPLY', n.math('MULTIPLY', seams, .006), n.math('SUBTRACT', 1, ribbed))
    return paint(n, n.mix(black, (.72, .71, .66), (.022, .022, .024)), under=bare(n), chips=.72, bare=either(n, ribbed, heads),
                 height=either(n, n.math('MULTIPLY', ribs(n, RIBS), ribbed), smooth, n.math('MULTIPLY', heads, .01)))


def build():
    turned([(RADIUS, 0), (RADIUS, -LENGTH)], 'short_skin', sides=96)
    for z in (-.025, -LENGTH + .025):
        ring(RADIUS - .005, z, .03, 'white' if z > -1 else 'steel', .05, sides=96)
    for z in (*RIBBED, -.2):
        ring(RADIUS - .005, z, .025, 'steel', .05, sides=96)
    # Both ends are domes, set back in the skirts.
    turned([(.9, -.14), (.9, 0), (RADIUS, 0)], 'primer', sides=96, cuts=4, detail=.6)
    dome(.9, -.14, -.05, 'primer')
    turned([(RADIUS, -LENGTH), (.9, -LENGTH), (.9, -LENGTH + .14)], 'primer', sides=96, cuts=4, detail=.6)
    dome(.9, -LENGTH + .14, -LENGTH + .05, 'primer', up=False)
    ring(.2, -.05, .07, 'steel', .04)
    ring(.16, -LENGTH + .05, .09, 'steel', .04)
    # Cable tunnel, in line with the one of the large tank.
    box((.1, .2, 2.16), 'white', Matrix.Translation((RADIUS, 0, -1.25)), .02)
    if not kit.light:
        for z in (-.5, -.9, -1.3, -1.7, -2.1):
            box((.112, .214, .04), 'steel', Matrix.Translation((RADIUS, 0, z)), .008)
    # A pipe past the ribbed bay, half sunk, between two fairings.
    rod((-RADIUS - .005, 0, -1.36), (-RADIUS - .005, 0, -2.16), .045, 'steel', 12)
    for z in (-1.34, -2.16):
        box((.11, .15, .13), 'white', Matrix.Translation((-RADIUS, 0, z)), .025)


def build_far():
    turned([(RADIUS, 0), (RADIUS, -LENGTH)], 'short_skin', sides=40, cuts=2)
    dome(RADIUS, 0, -.05, 'primer', sides=40, detail=.3)
    dome(RADIUS, -LENGTH, -LENGTH + .05, 'primer', up=False, sides=40, detail=.3)
    box((.1, .2, 2.16), 'white', Matrix.Translation((RADIUS, 0, -1.25)))
