"""Upper stage engine, for a 1.9 m mount inside an interstage. After the Agena's engine and the Delta's AJ10.

It only runs in vacuum, so a small chamber feeds a long slim bell, opened 25 times in area. The upper half of the
bell is cooled by tubes, the lower half is a thin sheet of dark metal that just glows."""
import math

import kit
from kit import (TAU, Matrix, Vector, along, bellows, bolts, box, flange, material, pipe, ring, rod, torus, turned,
                 worn_metal)

LENGTH, RADIUS, TEXTURE = 2.4, .95, 1024
SHARP = ()  # Baked at twice the size it is kept at, which smooths the edges of the hoops.
THROAT, EXIT = .1, .5
THROAT_Z, EXIT_Z = -.88, -LENGTH
CHAMBER, CHAMBER_Z = .19, -.44
JOINT_Z = -1.42  # Where the tubes end and the sheet begins.
TUBES = 72
TANK, TANK_AT = .205, Vector((.52, 0, -.4))
# The interstage stands under the ring: nothing else may reach beyond .8, or .75 in the lower half.


def curve(a, corner, b, steps):
    return [tuple(a[i] * (1 - t) ** 2 + corner[i] * 2 * t * (1 - t) + b[i] * t ** 2 for i in (0, 1))
            for t in (n / steps for n in range(steps + 1))]


# The bell leaves the throat at 30° and ends at 8°.
_x = ((EXIT - THROAT) - math.tan(math.radians(8)) * (THROAT_Z - EXIT_Z)) / (math.tan(math.radians(30)) - math.tan(math.radians(8)))
BELL = curve((THROAT, THROAT_Z), (THROAT + _x * math.tan(math.radians(30)), THROAT_Z - _x), (EXIT, EXIT_Z), 20)
WALL = [(CHAMBER, CHAMBER_Z), (CHAMBER, -.62)] + curve((CHAMBER, -.66), (CHAMBER, -.76), (.125, -.83), 5) + BELL


def wall_at(z):
    """Radius of the chamber or bell at a height."""
    for (r0, z0), (r1, z1) in zip(WALL, WALL[1:]):
        if z1 <= z <= z0:
            return r0 + (r1 - r0) * (z0 - z) / (z0 - z1)
    raise ValueError(z)


def finer(profile, material, at=Matrix(), sides=48, cuts=1, detail=1, by=2):
    """Like `turned`, but the light model follows the curve more closely: made larger, it drops fewer points."""
    turned([(x * by, z * by) for x, z in profile], material, at @ Matrix.Scale(1 / by, 4), sides, cuts, detail / by)


def hoop(z, thickness, height, material):
    """Around the bell, with sloping sides: upright ones are thinner than a pixel of the texture, and break up in it."""
    if not kit.light:
        turned([(wall_at(z + height / 2) - .002, z + height / 2), (wall_at(z) + thickness, z + height * .12),
                (wall_at(z) + thickness, z - height * .12), (wall_at(z - height / 2) - .002, z - height / 2)], material, sides=128)


@material
def cooled_bell(n):
    """Nickel tubes down to the joint, then smooth dark sheet, blued and bronzed by heat."""
    color, rough = worn_metal(n, (.56, .52, .46), (.43, .39, .34), .36, scale=7.)
    uneven = n.math('MULTIPLY', n.noise(5., 4., (1., 1., .3)), .3)
    high = n.math('ADD', n.z, uneven)
    throat = n.span(n.math('ABSOLUTE', n.math('SUBTRACT', high, THROAT_Z + .12)), .06, .36, .85, 0.)
    color = n.mix(throat, color, (.27, .14, .08))
    sheet = n.math('LESS_THAN', n.z, JOINT_Z)
    dark = n.mix(n.span(high, JOINT_Z - .38, JOINT_Z + .12), (.085, .085, .095), (.27, .17, .11))
    dark = n.mix(n.span(high, EXIT_Z + .1, EXIT_Z + .5, .7, 0.), dark, (.10, .13, .21))
    dark = n.mix(n.span(n.noise(9., 5., (1., 1., .15)), .5, .75, 0., .45), dark, (.23, .21, .19))
    around = n.math('MULTIPLY', n.math('ARCTAN2', n.y, n.x), TUBES / 2)
    out = n.math('SQRT', n.math('ADD', n.math('MULTIPLY', n.x, n.x), n.math('MULTIPLY', n.y, n.y)))
    ridges = n.math('MULTIPLY', n.math('ABSOLUTE', n.math('SINE', around)), n.math('MULTIPLY', out, .6 * math.pi / TUBES))
    return n.done(n.mix(sheet, color, dark), n.math('ADD', rough, n.math('MULTIPLY', sheet, .06), clamp=True), 1.,
                  n.math('MULTIPLY', ridges, n.math('SUBTRACT', 1., sheet)))


@material
def bell_inside(n):
    """Scorched: dark at the throat, paler and streaked towards the mouth."""
    streaks = n.noise(6., 5., (1., 1., .15))
    color = n.mix(n.span(streaks, .35, .7), (.2, .175, .155), (.5, .43, .37))
    return n.done(n.mix(n.span(n.z, THROAT_Z - .45, THROAT_Z - .05, 0., .9), color, (.015, .012, .012)), .55, .3)


@material
def titanium(n):
    """Of the pressure tanks: spun smooth, a little gold."""
    return n.done(*worn_metal(n, (.66, .58, .46), (.53, .45, .35), .27, scale=6.), 1.)


def ball(at, sides=64, steps=16):
    finer([(max(TANK * math.sin(math.pi * i / steps), .002), TANK * math.cos(math.pi * i / steps)) for i in range(steps + 1)],
           'titanium', Matrix.Translation(at), sides)


def build():
    frame()
    chamber()
    tanks()
    pump()


def build_far():
    """For distant views: only what shows in the outline. The rest is in the texture."""
    turned([(.002, 0), (RADIUS, 0), (RADIUS, -.15), (.002, -.15)], 'white', sides=40)
    for n in range(4):
        turn = TAU * (n + .5) / 4  # One strut of each pair.
        rod(Matrix.Rotation(turn + .24 * (-1) ** n, 4, 'Z') @ Vector((.755, 0, -.06)), Matrix.Rotation(turn, 4, 'Z') @ Vector((CHAMBER + .03, 0, -.66)),
            .035, 'primer', 8)
    turned([(.08, -.06), (.21, -.38), (CHAMBER, -.66), (THROAT, THROAT_Z), (.27, -1.3), (EXIT, EXIT_Z)], 'cooled_bell', sides=24)
    turned([(EXIT, EXIT_Z), (THROAT, THROAT_Z)], 'bell_inside', sides=24)
    for side in (1, -1):
        turned([(.002, TANK), (TANK * .87, TANK * .5), (TANK * .87, -TANK * .5), (.002, -TANK)], 'titanium',
               Matrix.Translation((side * TANK_AT.x, 0, TANK_AT.z)), 12)
    rod((0, .5, -.06), (0, .5, -.78), .11, 'cast', 12)
    rod((.06, .57, -.7), (.06, .57, -1.5), .055, 'hot_steel', 8)


def frame():
    """The ring that the stage stands on, closed by a plate, and the struts that carry the engine."""
    turned([(.002, 0), (RADIUS, 0)], 'white', sides=96, detail=.4)
    turned([(RADIUS, 0), (RADIUS, -.15), (.84, -.15), (.84, -.06)], 'white', sides=96, cuts=2)
    turned([(.84, -.06), (.002, -.06)], 'primer', sides=96, detail=.6)
    bolts(.81, -.06, 36, .011, flip=True)
    if not kit.light:
        for r in (.3, .62):  # Pressed stiffeners in the plate.
            torus(r, .016, 'primer', Matrix.Translation((0, 0, -.06)), 64, 8)
    for n in range(4):
        foot = Matrix.Rotation(TAU * (n + .5) / 4, 4, 'Z') @ Vector((CHAMBER + .03, 0, -.66))
        for side in (-.24, .24):
            rod(Matrix.Rotation(TAU * (n + .5) / 4 + side, 4, 'Z') @ Vector((.755, 0, -.06)), foot, .026, 'primer', 14)
    # The block it all pulls on.
    turned([(.13, -.06), (.13, -.1), (.07, -.15), (.07, -.3)], 'cast', sides=24)


def chamber():
    turned([(.05, -.27), (.13, -.3), (.19, -.35), (.205, -.4)], 'cast', sides=40)  # Oxygen dome.
    turned([(CHAMBER, -.395), (.255, -.4), (.255, -.465), (CHAMBER, -.47)], 'steel', sides=40)
    bolts(.228, -.4, 20, .011)
    bolts(.228, -.465, 20, .011, flip=True)
    finer(WALL, 'cooled_bell', sides=128, cuts=2)
    # Inside it is closed at the throat, which is dark anyway.
    turned([(EXIT, EXIT_Z)] + [(r - .012, z) for r, z in reversed(BELL[:-1])] + [(.002, THROAT_Z)], 'bell_inside', sides=128, cuts=2, detail=.6)
    turned([(CHAMBER - .01, -.63), (.235, -.635), (.235, -.69), (CHAMBER - .01, -.695)], 'steel', sides=40)  # The struts hold it here.
    for z in (-.54, -.78, -.88, -.98, -1.1, -1.24):
        hoop(z, .012, .03, 'steel')
    # The sheet is clamped on, and stiffened by three hoops.
    hoop(JOINT_Z, .024, .075, 'steel')
    for z in (-1.72, -2.02, -2.28):
        hoop(z, .011, .05, 'hot_steel')


def tanks():
    """Two of helium, to start the pump and press the propellants."""
    for side in (1, -1):
        at = Vector((side * TANK_AT.x, 0, TANK_AT.z))
        ball(at)
        ring(TANK - .004, 0, .01, 'steel', .03, Matrix.Translation(at), 48)
        rod(at + Vector((0, 0, .34)), at + Vector((0, 0, TANK - .03)), .045, 'steel', 12)
        flange(Matrix.Translation(at + Vector((0, 0, TANK + .01))), .045, count=6, bolt=.007, width=.02)
        pipe([at + Vector((0, 0, -TANK + .01)), at + Vector((0, 0, -TANK - .07)), (side * .36, -.03, -.74), (side * .17, -.03, -.56)],
             .016, 'steel', .05)


def pump():
    """Stands upright beside the chamber: oxygen above, fuel below, the turbine last."""
    at = Matrix.Translation((0, .5, -.3))
    rod((0, .5, -.06), (0, .5, -.31), .055, 'steel', 24)
    bellows((0, .5, -.12), (0, .5, -.24), .056, folds=4, depth=.014)
    turned([(.05, 0), (.1, -.02), (.1, -.06), (.07, -.1), (.07, -.15), (.1, -.17), (.1, -.23), (.07, -.26), (.07, -.3), (.145, -.32),
            (.15, -.33), (.15, -.4), (.13, -.43), (.002, -.45)], 'cast', at, 40)
    torus(.1, .045, 'cast', at @ Matrix.Translation((0, 0, -.06)), 40)
    torus(.1, .04, 'cast', at @ Matrix.Translation((0, 0, -.2)), 40)
    bolts(.125, -.32, 14, .008, at=at)
    ring(.15, -.365, .006, 'hot_steel', .04, at, 40)
    # Into the dome, and into the top of the tubes.
    pipe([(-.03, .49, -.36), (-.13, .26, -.36), (-.05, .1, -.33)], .034, 'steel', .08)
    pipe([(.03, .49, -.5), (.15, .3, -.54), (.07, .15, -.56)], .032, 'steel', .08)
    # Fuel comes from the plate on its own line, clear of the pump: closer than .07 the bake would look inside it.
    pipe([(.27, .54, -.06), (.27, .54, -.5), (.06, .52, -.5)], .04, 'steel', .09, 16)
    flange(along((.27, .54, -.17), (.27, .54, -1)), .04, count=8, bolt=.008, width=.022)
    # Spent gas leaves down beside the bell, turned a little outward.
    pipe([(0, .5, -.68), (0, .5, -.82), (0, .58, -.98), (0, .6, -1.5)], .06, 'hot_steel', .12, 24)
    flange(Matrix.Translation((0, .5, -.77)), .06, count=10, bolt=.008, width=.025)
    ring(.057, 0, .012, 'steel', .03, Matrix.Translation((0, .6, -1.47)), 32)
    turned([(.06, -.001), (.002, -.001)], 'bell_inside', Matrix.Translation((0, .6, -1.5)), 24)
    # Across from it, the box that runs the valves.
    box((.3, .15, .24), 'black', Matrix.Translation((0, -.52, -.26)), .015)
    box((.1, .1, .1), 'steel', Matrix.Translation((0, -.52, -.1)), .01)
    pipe([(0, -.46, -.3), (0, -.34, -.34), (.02, -.17, -.43)], .018, 'black', .05)
