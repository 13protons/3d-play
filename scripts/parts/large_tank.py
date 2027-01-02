"""Large tank, 3 m wide, 95 t of fuel: oxygen above, kerosene below. After the Atlas, Thor and Saturn I."""
import kit
from kit import TAU, Matrix, bolts, box, material, paint, pipe, ring, rod, turned

LENGTH, RADIUS, TEXTURE = 15, 1.5, 1024
REACH = 1.6  # Of the pipe and the cable tunnel on its sides.
SHARP = ('color',)  # The edges of its paint show.
SKIN = 1.47
RIBBED = ((-.9, -.3), (-10, -8.6), (-14.7, -14.1))  # Skirts, and the bay between the two tanks.
RIBS = 60


@material
def skin(n):
    """White with black quarters, so that cameras could see it roll. Smooth tanks, ribbed between them."""
    def band(low, high):
        return n.math('MULTIPLY', n.span(n.z, low - .01, low + .01), n.span(n.z, high + .01, high - .01))

    def either(shares):
        first, *rest = shares
        for share in rest:
            first = n.math('MAXIMUM', first, share)
        return first

    around = n.math('ARCTAN2', n.y, n.x)
    quarter = n.span(n.math('SINE', n.math('MULTIPLY', around, 2)), -.01, .01)
    black = either((n.math('MULTIPLY', quarter, band(-4.9, -1.7)),
                    n.math('MULTIPLY', n.math('SUBTRACT', 1, quarter), band(-13.3, -10.8)),
                    band(-LENGTH - 1, -14.1)))
    ribbed = either([band(*b) for b in RIBBED])
    ribs = n.math('MULTIPLY', n.math('ABSOLUTE', n.math('SINE', n.math('MULTIPLY', around, RIBS / 2))), .03)
    # Weld seams, every 1.54 m of its length and every sixth of its round.
    seams = either((n.span(n.math('PINGPONG', n.math('ADD', n.z, .9), .77), .03, 0),
                    n.span(n.math('PINGPONG', n.math('MULTIPLY', around, SKIN), SKIN * TAU / 12), .03, 0)))
    smooth = n.math('MULTIPLY', n.math('MULTIPLY', seams, .006), n.math('SUBTRACT', 1, ribbed))
    metal = n.mix(n.span(n.noise(3.), .35, .7), (.5, .5, .49), (.34, .34, .33))
    return paint(n, n.mix(black, (.72, .71, .66), (.022, .022, .024)), under=metal, chips=.72, bare=band(*RIBBED[1]),
                 height=n.math('ADD', n.math('MULTIPLY', ribs, ribbed), smooth))


def build():
    turned([(SKIN, 0), (SKIN, -LENGTH)], 'skin', sides=96)
    for z in (-.025, -LENGTH + .025):
        ring(SKIN - .005, z, .035, 'white', .05, sides=96)
    for low, high in RIBBED:
        for z in (low, high):
            ring(SKIN - .005, z, .03, 'steel', .07, sides=96)
    # Both ends are domes, set back in the skirts. The lower one mostly rests on an engine.
    turned([(.002 + 1.438 * i / 8, -.12 - .22 * (i / 8) ** 2) for i in range(9)] + [(1.44, 0), (SKIN, 0)], 'primer', sides=96)
    turned([(SKIN, -LENGTH), (1.44, -LENGTH), (1.44, -LENGTH + .34), (.002, -LENGTH + .12)], 'primer', sides=96)
    ring(.3, -.13, .09, 'steel', .05)
    bolts(.345, -.105, 24, .014)
    bolts(1.36, -.32, 48, .014)
    # Cable tunnel.
    box((.14, .32, 13.1), 'white', Matrix.Translation((SKIN - .01, 0, -7.5)), .03)
    if not kit.light:
        for n in range(1, 9):
            box((.15, .34, .05), 'steel', Matrix.Translation((SKIN - .008, 0, -.95 - 13.1 * n / 9)), .01)
    # Oxygen passes the fuel tank on the outside, half sunk into the skin.
    x = -SKIN - .03
    pipe([(-SKIN + .1, 0, -8.1), (x, 0, -8.5), (x, 0, -14.1), (-SKIN + .1, 0, -14.5)], .09, 'steel', .3, 12 if kit.light else 24)
    for z in (-9.3, -10.6, -11.9, -13.2):
        ring(.088, z, .02, 'black', .06, Matrix.Translation((x, 0, 0)), 24)


def build_far():
    turned([(.002, 0), (SKIN, 0), (SKIN, -LENGTH), (.002, -LENGTH)], 'skin', sides=40)
    box((.14, .32, 13.1), 'white', Matrix.Translation((SKIN - .01, 0, -7.5)))
    rod((-SKIN - .03, 0, -8.3), (-SKIN - .03, 0, -14.3), .09, 'steel', 12)
