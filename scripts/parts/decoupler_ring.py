"""Decoupler, a ring 1.9 m wide that lets go at its top edge. Explosive bolts on a cable, closed above and below."""
import kit
from kit import TAU, Matrix, box, material, paint, ring, torus, turned
from short_tank import band, dome, either, spots

LENGTH, RADIUS, TEXTURE = .3, .95, 256
REACH = 1.0  # Of the bolt boxes.
SHARP = ('color', 'normal', 'surface')
BOXES = 8  # One over each seam of the texture.


@material
def ring_skin(n):
    """Dark metal, with the band where it parts in faded orange, and the clips of the cable."""
    return paint(n, n.mix(band(n, -.105, -.025), (.045, .045, .047), (.62, .15, .035)), chips=.7,
                 bare=spots(n, BOXES * 2, -.2, RADIUS, .026))


@material
def charge(n):
    """Steel box with the black head of an explosive bolt."""
    color, rough = kit.worn_metal(n, (.56, .55, .53), (.42, .41, .39), .36)
    return n.done(n.mix(spots(n, BOXES, -.19, RADIUS + .045, .034, 0), color, (.02, .02, .02)), rough, 1.)


@material
def plate(n):
    """Dark plate under bare hoops and stiffeners."""
    away = n.math('SQRT', n.math('ADD', n.math('MULTIPLY', n.x, n.x), n.math('MULTIPLY', n.y, n.y)))
    across = n.math('MULTIPLY', n.math('ABSOLUTE', n.math('SINE', n.math('MULTIPLY', n.math('ARCTAN2', n.y, n.x), 6))), away)
    raised = either(n, n.span(across, .05, .015), n.span(away, .84, .87), n.span(away, .29, .26),
                    n.span(n.math('ABSOLUTE', n.math('SUBTRACT', away, .58)), .035, .015))
    color, rough = kit.worn_metal(n, (.50, .50, .49), (.38, .38, .37), .42, scale=3.)
    return n.done(n.mix(raised, (.10, .10, .105), color), rough, raised, n.math('MULTIPLY', raised, .003))


def build():
    turned([(RADIUS, 0), (RADIUS, -LENGTH)], 'ring_skin', sides=96, cuts=4)
    dome(RADIUS, 0, 0, 'plate', detail=.5)
    dome(RADIUS, -LENGTH, -LENGTH, 'plate', up=False, detail=.5)
    for z, height in ((-.012, .024), (-.118, .022), (-LENGTH + .018, .036)):
        ring(RADIUS - .005, z, .018, 'steel', height, sides=96)
    if not kit.light:
        # The cable that fires them.
        torus(RADIUS + .004, .012, 'black', Matrix.Translation((0, 0, -.2)), 96)
    for k in range(BOXES):
        box((.09, .17, .12), 'charge', Matrix.Rotation(TAU * k / BOXES, 4, 'Z') @ Matrix.Translation((RADIUS, 0, -.19)), .012)


def build_far():
    turned([(RADIUS, 0), (RADIUS, -LENGTH)], 'ring_skin', sides=40, cuts=4)
    dome(RADIUS, 0, 0, 'plate', sides=40, detail=.4)
    dome(RADIUS, -LENGTH, -LENGTH, 'plate', up=False, sides=40, detail=.4)
