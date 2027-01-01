/**
 * What the air does to a craft from every side, measured from pictures of it (see measure.ts) and looked up in flight.
 * All in the craft's body frame, nose along +z, about the body origin, as multiples of dynamic pressure.
 */
import type { Vec3 } from '../vehicle/mat3'

const RAD = Math.PI / 180
/** Degrees from the nose of the table's rings, closest where a flying rocket spends its time. */
const TO_SIDE = [0, 1, 2.5, 5, 7.5, 10, 15, 20, 30, 40, 50, 60, 70, 80, 90]
const RINGS = [...TO_SIDE, ...TO_SIDE.slice(0, -1).reverse().map((angle) => 180 - angle)]
/** Views in each ring, but one for the nose and one for the tail. */
const AROUND = 24

/**
 * Numbers per view: push and twist on the side in the wind, push and twist on the sheltered side, and how spin changes
 * the first two: for each axis of spin over airspeed, three of push and three of twist. Last, the part of the twist about
 * x and y that comes from push along z, in the wind and sheltered.
 */
export const COLUMNS = 34

/** Where the wind comes from in each view, in the table's order. */
export const VIEWS: Vec3[] = RINGS.flatMap((angle) => Array.from({ length: angle % 180 ? AROUND : 1 }, (_, k): Vec3 => {
  const [far, turn] = [angle * RAD, (k * 2 * Math.PI) / AROUND]
  return [Math.sin(far) * Math.cos(turn), Math.sin(far) * Math.sin(turn), Math.cos(far)]
}))

const row = (ring: number, k: number) =>
  (ring === 0 ? 0 : ring === RINGS.length - 1 ? VIEWS.length - 1 : 1 + (ring - 1) * AROUND + (k % AROUND)) * COLUMNS

const blend = new Float64Array(COLUMNS)

/** The table's numbers for wind from a unit direction, blended from the four views around it. Reused by the next call. */
export function lookUp(table: Float32Array, [x, y, z]: Vec3): Float64Array {
  const angle = Math.atan2(Math.hypot(x, y), z) / RAD
  let ring = 0
  while (ring < RINGS.length - 2 && RINGS[ring + 1] <= angle) ring++
  const down = (angle - RINGS[ring]) / (RINGS[ring + 1] - RINGS[ring])
  const turn = ((Math.atan2(y, x) / (2 * Math.PI) + 1) % 1) * AROUND
  const k = Math.floor(turn)
  const across = turn - k
  const [a, b, c, d] = [row(ring, k), row(ring, k + 1), row(ring + 1, k), row(ring + 1, k + 1)]
  for (let i = 0; i < COLUMNS; i++) {
    blend[i] = (1 - down) * ((1 - across) * table[a + i] + across * table[b + i]) + down * ((1 - across) * table[c + i] + across * table[d + i])
  }
  return blend
}

/** Straight lines between [Mach number, value]. */
function at(curve: [number, number][], mach: number): number {
  const next = curve.findIndex(([from]) => from > mach)
  if (next < 0) return curve[curve.length - 1][1]
  if (next === 0) return curve[0][1]
  const [[m0, v0], [m1, v1]] = [curve[next - 1], curve[next]]
  return v0 + ((mach - m0) / (m1 - m0)) * (v1 - v0)
}

/**
 * The pictures give the pressure of very fast air. Slower air flows around a slim craft flown nose on, and less so around
 * its side. Chosen so that a slim rocket has a drag coefficient of about 0.4, twice that near the speed of sound, and a
 * cylinder side on about 1.2.
 * shortcut: a blunt end gets too little drag below Mach 2, upgrade by measuring blunt and slim surfaces apart
 */
const NOSE_ON: [number, number][] = [[0.8, 0.3], [1.1, 0.55], [2, 0.6], [5, 0.92]]
const SIDE_ON: [number, number][] = [[0.6, 0.9], [1.1, 1.15], [3, 0.92]]
/** Suction on the sheltered side. */
const SHELTERED: [number, number][] = [[0.8, 0.12], [1.1, 0.2], [2, 0.12], [5, 0.02]]

/**
 * Push (N) and twist about the centre of mass (N m), in the body frame.
 * `velocity` is the centre of mass's through the air and `spin` the craft's turning (rad/s), both in the body frame.
 */
export function airLoads(
  table: Float32Array,
  { velocity, spin, centerOfMass: [cx, cy, cz], density, speedOfSound }: {
    velocity: Vec3
    spin: Vec3
    centerOfMass: Vec3
    density: number
    speedOfSound: number
  },
): { force: Vec3; torque: Vec3 } {
  const [p, q, r] = spin
  // The table is about the body origin, which a turning craft moves differently from its centre of mass.
  const v: Vec3 = [velocity[0] - (q * cz - r * cy), velocity[1] - (r * cx - p * cz), velocity[2] - (p * cy - q * cx)]
  const speed = Math.hypot(...v)
  if (!(speed > 0)) return { force: [0, 0, 0], torque: [0, 0, 0] }
  const wind: Vec3 = [v[0] / speed, v[1] / speed, v[2] / speed]
  const mach = speed / speedOfSound
  const aside = 1 - wind[2] ** 2
  const across = at(SIDE_ON, mach)
  const along = at(NOSE_ON, mach) * (1 - aside) + across * aside
  const suction = at(SHELTERED, mach)
  // Only the push along the craft drops when it flies nose on: a slim nose is pushed aside as in very fast air, while the
  // air closes again behind a body it meets at a small angle.
  const facing = (i: number) => (i === 2 ? along : across)
  const sheltered = (i: number) => (i === 2 ? suction : suction * Math.sqrt(aside))
  const pressure = 0.5 * density * speed * speed
  const found = lookUp(table, wind)
  const load = (i: number) => pressure * (
    facing(i) * found[i] + across * (p * found[12 + i] + q * found[18 + i] + r * found[24 + i]) / speed + sheltered(i) * found[6 + i])
  const force: Vec3 = [load(0), load(1), load(2)]
  const [fx, fy, fz] = force
  // `load` took all of the twist for one from push aside.
  const [tx, ty] = [30, 31].map((i) => pressure * ((along - across) * found[i] + (suction - suction * Math.sqrt(aside)) * found[i + 2]))
  return { force, torque: [load(3) + tx - (cy * fz - cz * fy), load(4) + ty - (cz * fx - cx * fz), load(5) - (cx * fy - cy * fx)] }
}
