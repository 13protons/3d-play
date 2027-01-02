"""Booster engine, 1,500 kN at sea level, for the 3 m tank. After the H-1 and the Atlas boosters.

At 40 bar that thrust takes a throat 0.58 m wide; opened ten times in area, the bell ends 1.9 m wide."""
import math

from kit import (TAU, Matrix, Vector, along, bellows, bolts, box, every, flange, material, pipe, ring, rod, torus, turned,
                 worn_metal)

LENGTH, RADIUS, TEXTURE = 4.2, 1.5, 2048
THROAT, EXIT = .29, .95
THROAT_Z, EXIT_Z = -2.12, -LENGTH
CHAMBER, CHAMBER_Z = .42, -1.3
TUBES = 180


def curve(a, corner, b, steps):
    return [tuple(a[i] * (1 - t) ** 2 + corner[i] * 2 * t * (1 - t) + b[i] * t ** 2 for i in (0, 1))
            for t in (n / steps for n in range(steps + 1))]


# The bell leaves the throat at 32° and ends at 9°.
_x = ((EXIT - THROAT) - math.tan(math.radians(9)) * (THROAT_Z - EXIT_Z)) / (math.tan(math.radians(32)) - math.tan(math.radians(9)))
BELL = curve((THROAT, THROAT_Z), (THROAT + _x * math.tan(math.radians(32)), THROAT_Z - _x), (EXIT, EXIT_Z + .03), 22)
WALL = ([(CHAMBER, CHAMBER_Z), (CHAMBER, -1.5), (CHAMBER, -1.66)]
        + curve((CHAMBER, -1.7), (CHAMBER - .01, -1.88), (.33, -2.0), 6) + [(.302, -2.06)] + BELL)


def wall_at(z):
    """Radius of the chamber or bell at a height."""
    for (r0, z0), (r1, z1) in zip(WALL, WALL[1:]):
        if z1 <= z <= z0:
            return r0 + (r1 - r0) * (z0 - z) / (z0 - z1)
    raise ValueError(z)


def tube_ridges(n):
    """Height of the cooling tubes that the wall is made of."""
    around = n.math('MULTIPLY', n.math('ARCTAN2', n.y, n.x), TUBES / 2)
    out = n.math('SQRT', n.math('ADD', n.math('MULTIPLY', n.x, n.x), n.math('MULTIPLY', n.y, n.y)))
    return n.math('MULTIPLY', n.math('ABSOLUTE', n.math('SINE', around)), n.math('MULTIPLY', out, .6 * math.pi / TUBES))


@material
def tubes(n):
    """Brazed nickel tubes: browned by heat at the throat, sooty towards the end."""
    color, rough = worn_metal(n, (.52, .49, .45), (.40, .37, .33), .4, scale=5.)
    ridges = tube_ridges(n)
    uneven = n.math('MULTIPLY', n.noise(5., 4., (1., 1., .3)), .5)
    throat = n.span(n.math('ADD', n.math('ABSOLUTE', n.math('SUBTRACT', n.z, THROAT_Z - .05)), uneven), .2, .85, .85, 0.)
    color = n.mix(throat, color, (.25, .14, .085))
    soot = n.span(n.math('ADD', n.z, uneven), EXIT_Z + .2, EXIT_Z + .75, .8, 0.)
    return n.done(n.mix(soot, color, (.045, .04, .037)), n.math('ADD', rough, n.math('MULTIPLY', soot, .3), clamp=True), 1., ridges)


@material
def sooty_tubes(n):
    """Inside of the bell."""
    soot = n.noise(4., 5., (1., 1., .25))
    return n.done(n.mix(n.span(soot, .35, .7), (.03, .027, .025), (.13, .11, .095)), .72, .6, tube_ridges(n))


def build():
    frame()
    chamber()
    pump()
    plumbing()
    steering()


def frame():
    """What the tank stands on: a riveted ring, closed by a plate, and the struts that carry the thrust to it."""
    turned([(.002, -.03), (1.44, -.03), (1.44, 0), (1.47, 0), (1.47, -.3), (1.44, -.3), (1.44, -.2)], 'white', sides=96, cuts=4)
    turned([(1.44, -.2), (.002, -.2)], 'primer', sides=96, detail=.6)
    for z in (-.025, -.275):
        ring(1.465, z, .035, 'white', .05, sides=96, cuts=4)
    for n in range(48):
        a = TAU * n / 48
        box((.03, .03, .2), 'white', Matrix.Rotation(a, 4, 'Z') @ Matrix.Translation((1.475, 0, -.15)), .004)
    bolts(1.41, -.2, 48, .014, flip=True)
    # Beams across the plate, and the block that the engine swings on.
    for n in range(8):
        turn = Matrix.Rotation(TAU * (n + .5) / 8, 4, 'Z')
        box((1.2, .06, .1), 'primer', turn @ Matrix.Translation((.84, 0, -.25)))
        rod(turn @ Vector((1.36, 0, -.28)), turn @ Vector((.2, 0, -.72)), .042, 'primer')
        rod(turn @ Vector((1.38, 0, -.24)), turn @ Vector((1.3, 0, -.34)), .065, 'steel')
    turned([(.002, -.2), (.3, -.2), (.3, -.26), (.16, -.34), (.16, -.62), (.26, -.66), (.26, -.78), (.14, -.84), (.002, -.84)], 'cast')
    bolts(.27, -.26, 12, .016, flip=True)
    box((.44, .12, .16), 'cast', Matrix.Translation((0, 0, -.88)), .02)
    box((.12, .44, .16), 'cast', Matrix.Translation((0, 0, -.9)), .02)


def chamber():
    # Oxygen dome, bolted to the injector.
    turned([(.002, -.94), (.16, -.95), (.28, -.99), (.36, -1.06), (.39, -1.14), (.39, -1.18)], 'cast', sides=64)
    ring(.38, -1.2, .13, 'steel', .05)
    ring(.38, -1.255, .13, 'steel', .05)
    bolts(.475, -1.175, 36, .016)
    bolts(.475, -1.28, 36, .016, flip=True)
    wall = every(2, WALL[:12]) + every(5, WALL[12:])  # Close rows at the waist, where the hoops would sink in.
    turned(wall + [(EXIT + .012, EXIT_Z + .012), (EXIT + .012, EXIT_Z), (EXIT - .012, EXIT_Z)], 'tubes', sides=128, cuts=2)
    turned([(r - .012, z) for r, z in reversed(wall)] + [(.002, CHAMBER_Z)], 'sooty_tubes', sides=96, cuts=2, detail=.6)
    # Fuel goes in here, down the tubes, round the rim and back up.
    torus(CHAMBER + .06, .075, 'steel', Matrix.Translation((0, 0, -1.37)), around=14)
    torus(EXIT + .005, .034, 'hot_steel', Matrix.Translation((0, 0, EXIT_Z + .036)), 128, 10, cuts=2)
    for z in (-1.52, -1.64, -1.76, -1.88, -2.0, -2.12, -2.24, -2.4):
        ring(wall_at(z) - .006, z, .03, 'steel', .05)
    for z in (-2.6, -2.82, -3.06, -3.32, -3.6, -3.88):
        ring(wall_at(z) - .008, z, .03, 'steel', .036, sides=96, cuts=2)


# The pumps and their turbine share a shaft beside the chamber, along Y.
SHAFT = Vector((.86, 0, -1.22))


def shaft(y):
    return along(SHAFT + Vector((0, y, 0)), SHAFT + Vector((0, y - 1, 0)))


def pump():
    # Oxygen pump, gearbox, fuel pump, turbine.
    turned([(.002, 0), (.12, 0), (.14, -.03), (.17, -.1), (.17, -.16), (.13, -.2), (.13, -.27), (.19, -.3), (.19, -.42),
            (.14, -.45), (.14, -.53), (.17, -.56), (.17, -.64), (.11, -.69), (.11, -.74), (.23, -.76), (.25, -.78), (.25, -.88),
            (.21, -.92), (.002, -.93)], 'cast', shaft(.45))
    torus(.17, .075, 'cast', shaft(.32), 40, 14)
    torus(.17, .07, 'cast', shaft(-.15), 40, 14)
    turned([(.255, 0), (.262, -.005), (.262, -.06), (.255, -.065)], 'hot_steel', shaft(-.35))
    bolts(.16, 0, 14, .012, at=shaft(.025))
    bolts(.215, .0, 20, .012, at=shaft(-.305))
    bolts(.17, -.93, 12, .012, at=shaft(.45), flip=True)
    box((.24, .2, .3), 'cast', Matrix.Translation(SHAFT + Vector((0, .09, .05))), .03)
    # Held to the chamber by two arms.
    for y in (.06, -.26):
        rod((.45, y * .6, -1.23), (.74, y, -1.23), .035, 'steel')
        rod((.42, y * .6, -1.62), (.76, y, -1.34), .025, 'steel')


def plumbing():
    o, f, t = (SHAFT + Vector((0, y, 0)) for y in (.45, -.15, -.45))
    # Oxygen comes straight down to the end of its pump, fuel to the top of its own.
    pipe([(1.02, .78, -.2), (1.02, .78, -1.22), o + Vector((.0, .0, 0))], .11, 'steel', .2, 24)
    bellows((1.02, .78, -.48), (1.02, .78, -.68), .112)
    flange(along((1.02, .78, -.4), (1.02, .78, -1)), .11)
    flange(along((1.02, .78, -.76), (1.02, .78, -1)), .11)
    flange(along(o, o + Vector((0, 1, 0))), .11, count=12)
    pipe([(1.02, -.17, -.2), (1.02, -.17, -.9), f + Vector((.04, -.01, .12))], .095, 'steel', .2, 24)
    bellows((1.02, -.17, -.48), (1.02, -.17, -.66), .097)
    flange(along((1.02, -.17, -.4), (1.02, -.17, -1)), .095)
    flange(along((1.02, -.17, -.74), (1.02, -.17, -1)), .095)
    # High pressure: oxygen over into the dome, fuel round to its ring.
    pipe([SHAFT + Vector((-.05, .32, .2)), (.8, .32, -.86), (.3, .2, -.86), (.16, .1, -1.02)], .065, 'steel', .15, 20)
    flange(along((.68, .289, -.86), (.3, .2, -.86)), .065, count=8)
    pipe([SHAFT + Vector((0, -.15, -.2)), (.86, -.15, -1.58), (.66, -.5, -1.58), (.36, -.44, -1.42), (.3, -.38, -1.37)], .062, 'steel', .15, 20)
    flange(along((.76, -.325, -1.58), (.66, -.5, -1.58)), .062, count=8)
    # Gas generator: a small burner that drives the turbine.
    turned([(.002, .0), (.05, 0), (.08, -.03), (.08, -.2), (.1, -.22), (.1, -.25), (.08, -.27), (.08, -.36), (.05, -.42), (.05, -.5)],
           'hot_steel', along((.62, -.88, -.78), (.82, -.5, -1.14)), 32)
    bolts(.085, -.2, 10, .009, at=along((.62, -.88, -.78), (.82, -.5, -1.14)))
    pipe([(.64, -.84, -.81), (.5, -.7, -.7), (.5, -.1, -.86), (.62, .2, -.88)], .018, 'steel', .08, 10)
    pipe([(.68, -.8, -.84), (.94, -.74, -.72), (1.1, -.5, -.9), (1.0, -.16, -1.14)], .018, 'steel', .08, 10)
    # Spent gas: from the turbine, through the exchanger that warms the tanks' pressure gas, down beside the bell.
    pipe([t + Vector((0, -.02, 0)), (.86, -.66, -1.22), (1.02, -.66, -1.45), (1.02, -.66, -1.7)], .12, 'hot_steel', .2, 24)
    turned([(.12, 0), (.165, -.06), (.165, -.55), (.125, -.63)], 'hot_steel', Matrix.Translation((1.02, -.66, -1.68)), 40)
    for z in (-1.77, -1.99, -2.2):
        ring(.16, 0, .018, 'steel', .025, Matrix.Translation((1.02, -.66, z)), 40)
    flange(Matrix.Translation((1.02, -.66, -1.66)), .12, count=12)
    flange(Matrix.Translation((1.02, -.66, -2.36)), .12, count=12)
    pipe([(1.02, -.66, -2.28), (1.02, -.66, -3.0), (1.07, -.7, -3.5), (1.07, -.7, -4.08)], .12, 'hot_steel', .5, 28)
    ring(.115, 0, .012, 'hot_steel', .03, Matrix.Translation((1.07, -.7, -4.08)), 32)
    turned([(.113, -.6), (.113, 0)], 'sooty_tubes', Matrix.Translation((1.07, -.7, -3.48)), 28)
    for z in (-2.82, -3.6):
        r = wall_at(z)
        rod((r * .84, -r * .58, z), (1.0, -.64, z), .016, 'steel', 8)
    # Small lines and a loom, strapped to the chamber on the far side.
    for n, (turn, size) in enumerate(((2.3, .014), (2.42, .01), (2.52, .018), (3.5, .012), (3.6, .012))):
        c, s = math.cos(turn), math.sin(turn)
        pipe([(c * 1.1, s * 1.1, -.2), (c * 1.1, s * 1.1, -.55), (c * .62, s * .62, -.95), (c * .62, s * .62, -1.45 - n * .05), (c * .5, s * .5, -1.6 - n * .05)],
             size, 'cable' if n in (2, 4) else 'steel', .08, 8)
    box((.1, .3, .22), 'black', Matrix.Rotation(2.9, 4, 'Z') @ Matrix.Translation((.66, 0, -1.22)), .012)
    for y in (-.08, .0, .08):
        p = Matrix.Rotation(2.9, 4, 'Z')
        pipe([p @ Vector((.66, y, -1.12)), p @ Vector((.66, y, -.9)), p @ Vector((.95, y * 1.6, -.6)), p @ Vector((.95, y * 1.6, -.2))], .014, 'cable', .08, 8)
    # Bottle of gas that starts the turbine.
    b = Matrix.Translation((-.25, -.85, -.72))
    turned([(.002 + .2 * math.sin(math.pi * i / 16), .2 * math.cos(math.pi * i / 16)) for i in range(17)], 'white', b, 40)
    ring(.196, 0, .012, 'steel', .03, b, 40)
    pipe([(-.25, -.85, -.9), (-.25, -.85, -1.0), (.3, -.95, -1.0), (.66, -.84, -.86)], .016, 'steel', .08, 10)
    for x in (-.14, .14):
        rod((-.25 + x, -.85, -.68), (-.25 + x * 1.4, -.85, -.22), .016, 'steel', 8)


def steering():
    """Two rams that swing the engine, a quarter turn apart."""
    for turn in (1.9, 3.95):
        place = Matrix.Rotation(turn, 4, 'Z')
        top, foot = place @ Vector((1.26, 0, -.3)), place @ Vector((.6, 0, -1.78))
        way = foot - top
        rod(top, top + way * .58, .055, 'black', 20)
        rod(top + way * .56, top + way * .6, .065, 'steel', 20)
        rod(top + way * .58, foot, .026, 'steel', 14)
        box((.13, .09, .1), 'steel', Matrix.Translation(top), .015)
        box((.28, .1, .09), 'cast', place @ Matrix.Translation((.52, 0, -1.78)), .015)
        pipe([top + way * .08 + place @ Vector((0, .05, 0)), top + way * .1 + place @ Vector((0, .13, 0)), place @ Vector((1.15, .2, -.2))], .012, 'cable', .05, 8)
