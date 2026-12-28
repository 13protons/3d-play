import type { Vec3 } from './cube'

/** The most one size of crater digs and raises, per metre of its diameter. */
export const CRATER_DEPTH = 0.12
export const CRATER_RIM = 0.03
/** The most that rounding takes off a rim, per metre of blur: 2.5 / 4 of the depth over the radius, at most 0.24. */
export const CRATER_ROUNDING = 0.15

// Rotations as integer quaternions, chosen so that no two bring their axes, nor x, y and z,
// within 14 degrees of each other. They make rational matrices: no trigonometry to differ.
const TURNS = [
  [1, 3, 3, 5], [4, 1, 3, -4], [4, 0, -1, 4], [2, 5, -1, 0], [3, -5, -1, 5], [1, 3, 1, 5], [4, 4, 0, 1], [1, 2, -4, -3],
  [1, -4, -3, -5], [2, 3, -4, 0], [1, -1, -2, 4], [3, -5, 1, 2], [4, 2, -5, 0], [2, 5, -5, 4], [2, 5, 0, -4], [2, -4, 0, -3],
].map(([a, b, c, d]) => [
  a * a + b * b - c * c - d * d, 2 * (b * c - a * d), 2 * (b * d + a * c),
  2 * (b * c + a * d), a * a - b * b + c * c - d * d, 2 * (c * d - a * b),
  2 * (b * d - a * c), 2 * (c * d + a * b), a * a - b * b - c * c + d * d,
].map((entry) => entry / (a * a + b * b + c * c + d * d)))

/**
 * The cubes one size of crater is drawn in: a point p (metres from the body's centre) is at
 * `turn` (row-major) times p, plus `shift` on each axis, and the cubes have side `side`.
 * What they hold is drawn from `seed`.
 */
export interface Grid { turn: number[]; shift: number; side: number; seed: number }

export function craterGrid(radius: number, diameter: number, seed: number): Grid {
  const side = 1.5 * diameter
  let halvings = 0
  for (let size = diameter; size >= 2; size /= 2) halvings++
  // Where the sphere faces a grid axis it stays level with the grid for kilometres, and would be
  // bare if it lay along a cube wall there: shift so both ends of each axis fall well inside.
  const phase = radius / side - Math.round(radius / side)
  return { turn: TURNS[halvings % TURNS.length], shift: Math.abs(phase) < 0.25 ? side / 2 : 0, side, seed: mix(mix(seed) ^ diameter) }
}

// Integer arithmetic only, so every machine draws the same craters.
export function mix(n: number): number {
  n = Math.imul(n ^ (n >>> 16), 0x21f0aaad)
  n = Math.imul(n ^ (n >>> 15), 0x735a2d97)
  return (n ^ (n >>> 15)) >>> 0
}

/** The crater in the cube a point lies in, with the point's distances from its middle and the cube's wall. */
interface Near { away: number; cut: number; depth: number; wall: number }

function craterNear([px, py, pz]: Vec3, radius: number, { turn: m, shift, side, seed }: Grid): Near {
  const diameter = side / 1.5
  // Turned about the body's centre, so distances from the sphere are unchanged.
  const x = m[0] * px + m[1] * py + m[2] * pz
  const y = m[3] * px + m[4] * py + m[5] * pz
  const z = m[6] * px + m[7] * py + m[8] * pz
  const ix = Math.floor((x + shift) / side)
  const iy = Math.floor((y + shift) / side)
  const iz = Math.floor((z + shift) / side)
  let state = mix(mix(mix(seed ^ ix) ^ iy) ^ iz)
  const random = () => mix((state = (state + 0x9e3779b9) | 0)) / 2 ** 32

  const inside = (at: number, index: number) => Math.min(at + shift - index * side, (index + 1) * side - at - shift)
  const wall = Math.min(inside(x, ix), inside(y, iy), inside(z, iz))
  const none = { away: Infinity, cut: 1, depth: 0, wall }

  if (random() >= 0.6) return none
  const size = diameter * (0.25 + 0.25 * random())
  const h = random()
  const wear = 0.1 + 0.5 * h * h * h
  const room = 0.75 * diameter - 1.5 * size
  const cx = (ix + 0.5) * side - shift + room * (2 * random() - 1)
  const cy = (iy + 0.5) * side - shift + room * (2 * random() - 1)
  const cz = (iz + 0.5) * side - shift + room * (2 * random() - 1)

  const distance = Math.sqrt(cx * cx + cy * cy + cz * cz)
  const off = Math.abs(distance - radius)
  if (off > 0.8 * size) return none
  // The circle the sphere cuts from the crater.
  const cut = Math.sqrt(size * size - off * off)
  const scale = radius / distance
  const dx = x - cx * scale
  const dy = y - cy * scale
  const dz = z - cz * scale
  return { away: Math.sqrt(dx * dx + dy * dy + dz * dz), cut, depth: 0.4 * cut * wear, wall }
}

/** Height at t from the middle of a crater whose rim is at 1: up to the rim, then down to nothing. */
function profile(t: number, depth: number): number {
  if (t >= 1.5) return 0
  const rim = depth / 4
  if (t < 1) return -depth + (depth + rim) * t * t
  const out = (t - 1) / 0.5
  return rim * (1 - out * out * (3 - 2 * out))
}

/** How far a rim is rounded, as `rounded` takes it: no more than leaves a small crater its shape. */
const roundness = (blur: number, cut: number) => Math.min(0.3, blur / cut)

/** `profile`, less a smooth bump that takes the corner off the rim, up to `round` either side of it. */
function rounded(t: number, depth: number, round: number): number {
  const over = round - Math.abs(t - 1)
  // The slope drops by 2.5 × depth at the rim; this spreads the drop evenly.
  return profile(t, depth) - (over > 0 ? 2.5 * depth * over * over / (4 * round) : 0)
}

/**
 * Height one size of crater adds at a point on the reference sphere (metres from the body's
 * centre). Each cube of its grid holds at most one crater, which never reaches outside it.
 * Its rim is rounded over `blur` metres either side.
 */
export function craterHeight(point: Vec3, radius: number, grid: Grid, blur: number): number {
  const { away, cut, depth } = craterNear(point, radius, grid)
  return rounded(away / cut, depth, roundness(blur, cut))
}

/** True bounds of `craterHeight` within `reach` metres of a point, for this `blur` and any smaller. */
export function craterRange(point: Vec3, radius: number, grid: Grid, reach: number, blur: number): [number, number] {
  const { away, cut, depth, wall } = craterNear(point, radius, grid)
  const diameter = grid.side / 1.5
  const from = Math.max(0, away - reach) / cut
  const to = (away + reach) / cut
  // Rounding only lowers it, and still leaves one rise and one fall. Unrounded, the top is at the rim.
  const round = roundness(blur, cut)
  let low = Math.min(rounded(from, depth, round), rounded(to, depth, round))
  let high = profile(Math.min(to, Math.max(from, 1)), depth)
  if (wall < reach) {
    // Craters in the next cubes start from nothing at the wall. At the most wear, 0.6, they
    // climb 0.18 per metre outside the rim and drop 0.6 per metre inside it.
    low = Math.min(low, -0.6 * reach)
    high = Math.max(high, 0.18 * reach)
  }
  return [Math.max(low, -CRATER_DEPTH * diameter), Math.min(high, CRATER_RIM * diameter)]
}
