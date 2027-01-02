"""Interstage, the hollow cone from a 3 m stage to one of 1.9 m. The upper engine hangs inside; it stays below as they part."""
import kit
from kit import material, paint, ring, turned
from short_tank import band, bare, either, ribs, spots

LENGTH, RADIUS, TEXTURE = 2.5, 1.5, 512
TOP = .95
WALL = .05
SHARP = ('color', 'normal')
RIBBED = (-2.14, -.86)
VENTS = -.71


def out(z):
    """Radius of the outside at a height."""
    return TOP - (RADIUS - TOP) * z / LENGTH


def vents(n, radius):
    """The holes, and with their rims."""
    return spots(n, 8, VENTS, radius, .07), spots(n, 8, VENTS, radius, .1)


@material
def cone_skin(n):
    """Corrugated bare metal below a black band, white at both ends."""
    ribbed = either(n, band(n, RIBBED[0], -1.54), band(n, -1.46, RIBBED[1]))
    hole, rim = vents(n, out(VENTS))
    heads = either(n, *(spots(n, count, z, out(z), .016, phase) for z, count, phase in ((-.1, 32, .5), (VENTS, 24, 0), (-2.3, 48, .5))))
    bare_metal = either(n, band(n, *RIBBED), band(n, -.045, 1), band(n, -3, -LENGTH + .045), rim, heads)
    return paint(n, n.mix(band(n, -.56, -.16), (.72, .71, .66), (.022, .022, .024)),
                 under=n.mix(hole, bare(n), (.004, .004, .004)), chips=.72, bare=bare_metal,
                 height=either(n, n.math('MULTIPLY', ribs(n, 64, .035), ribbed), n.math('MULTIPLY', n.math('SUBTRACT', rim, hole), .012),
                               n.math('MULTIPLY', heads, .01), n.math('MULTIPLY', band(n, -1.525, -1.475), .02)))


@material
def inside(n):
    """Zinc chromate with stringers."""
    hole, rim = vents(n, out(VENTS) - WALL)
    return paint(n, (.33, .37, .11), under=n.mix(hole, (.5, .5, .49), (.004, .004, .004)), roughness=.62, bare=rim,
                 height=n.math('MULTIPLY', ribs(n, 48, .02), n.math('SUBTRACT', 1, rim)))


def build():
    turned([(TOP, 0), (RADIUS, -LENGTH)], 'cone_skin', sides=96, cuts=4)
    turned([(RADIUS - WALL, -LENGTH), (TOP - WALL, 0)], 'inside', sides=96, cuts=4, detail=.7)
    turned([(TOP - WALL, 0), (TOP, 0)], 'steel', sides=96, cuts=4)
    turned([(RADIUS, -LENGTH), (RADIUS - WALL, -LENGTH)], 'steel', sides=96, cuts=4)
    if kit.light:
        return
    for z in RIBBED:
        ring(out(z) - .012, z, .035, 'steel', .05, sides=96)
    # Frames on the inside.
    for z in (-.05, -1.18, -1.82, -LENGTH + .05):
        r = out(z) - WALL
        turned([(r + .01, z - .05), (r - .03, z - .03), (r - .03, z + .03), (r + .01, z + .05)], 'primer', sides=96)


def build_far():
    turned([(TOP, 0), (RADIUS, -LENGTH)], 'cone_skin', sides=40, cuts=2)
    turned([(RADIUS - WALL, -LENGTH), (TOP - WALL, 0)], 'inside', sides=40, cuts=2, detail=.7)
    turned([(TOP - WALL, 0), (TOP, 0)], 'steel', sides=40, cuts=2)
    turned([(RADIUS, -LENGTH), (RADIUS - WALL, -LENGTH)], 'steel', sides=40, cuts=2)
