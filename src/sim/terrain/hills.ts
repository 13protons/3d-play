import { craterGrid, mix } from './craters.ts'
import { CUBE_FACES, directionToFace, faceToDirection } from './cube.ts'
import type { CubeFace, Vec3 } from './cube'
import type { MapIndex } from './mapLayers'

/** Sides in metres of the cubes of each size of hill: a hill and its valley are about two cubes across. */
export const HILL_SIDES = [15360, 7680, 3840, 1920, 960, 480, 240, 120, 60]
/** Metres per metre: 99.9% of the ground climbs less. shortcut: a few narrow creases climb more, find a true bound if tiles vanish at the screen's edge. */
export const HILL_SLOPE = 2.5
/** The layer, by its samples per face, whose real ground takes the place of each size. */
const REPLACED_BY = [4096, 32768, 32768, 32768, 32768, 65536, 131072, 262144, 262144]
/** Every land has some hills. */
const GENTLE = 0.04
/** Metres between the highest and lowest ground around a place where it starts to be rugged, and where it is most so. */
const RELIEF = [100, 1800]
const RELIEF_REACH = 50_000
const RELIEF_CELLS = 64
/** Blocks along a chunk's side in the index's `real`. */
export const REAL_BLOCKS = 16

/** The first sizes are mountains; the rest are gullies down their sides. */
const MASSES = 2
/** The most each size raises or digs in the most rugged country, per metre of its cubes' side. */
export const SHARES = [0.24, 0.17, 0.11, 0.09, 0.07, 0.06, 0.05, 0.04, 0.035]
const across: Vec3 = [0, 0, 0]

const smooth = (t: number) => t * t * (3 - 2 * t)
const clamp = (t: number) => Math.max(0, Math.min(1, t))

export interface Hills {
  /** What hills add to ground that the maps put at `mapped`. */
  height(direction: Vec3, point: Vec3, smallestFeature: number, mapped: number): number
  /** 0 to 1; changes by at most `spacing / 40 km` or so between points. */
  rugged(direction: Vec3): number
  /** About how far the sizes left out at this detail raise or dig the ground that the maps put at `mapped`. */
  hidden(direction: Vec3, smallestFeature: number, mapped: number): number
}

type Lattice = ReturnType<typeof craterGrid> & { read: (point: Vec3) => void; cut: (point: Vec3, across: Vec3) => void }
/** What a lattice leaves: the value, about -1 to 1, and its slopes along x, y and z per side. */
const out = { value: 0, x: 0, y: 0, z: 0 }

function lattice(radius: number, size: number, seed: number): Lattice {
  const grid = craterGrid(radius, size / 1.5, seed ^ 0x48494c4c)
  const { turn: m, shift, side } = grid
  let ix = NaN
  let iy = NaN
  let iz = NaN
  let u = 0
  let v = 0
  let w = 0
  /** Three random numbers from -1 to 1 for each corner of the cube read last. */
  const g = new Float64Array(24)
  const enter = ([px, py, pz]: Vec3) => {
    const x = (m[0] * px + m[1] * py + m[2] * pz + shift) / side
    const y = (m[3] * px + m[4] * py + m[5] * pz + shift) / side
    const z = (m[6] * px + m[7] * py + m[8] * pz + shift) / side
    const fx = Math.floor(x)
    const fy = Math.floor(y)
    const fz = Math.floor(z)
    u = x - fx
    v = y - fy
    w = z - fz
    if (fx === ix && fy === iy && fz === iz) return
    ix = fx
    iy = fy
    iz = fz
    for (let i = 0; i < 8; i++) {
      const random = mix(mix(mix(grid.seed ^ (ix + (i & 1))) ^ (iy + ((i >> 1) & 1))) ^ (iz + (i >> 2)))
      for (let k = 0; k < 3; k++) g[3 * i + k] = ((random >>> (10 * k)) & 1023) / 511.5 - 1
    }
  }
  return {
    ...grid,
    /** Smooth random hills. */
    read(point) {
      enter(point)
      const su = smooth(u)
      const sv = smooth(v)
      const sw = smooth(w)
      const du = 6 * u * (1 - u)
      const dv = 6 * v * (1 - v)
      const dw = 6 * w * (1 - w)
      let value = 0
      let gx = 0
      let gy = 0
      let gz = 0
      for (let i = 0; i < 8; i++) {
        const a = i & 1
        const b = (i >> 1) & 1
        const c = i >> 2
        const wa = a ? su : 1 - su
        const wb = b ? sv : 1 - sv
        const wc = c ? sw : 1 - sw
        const at = g[3 * i] * (u - a) + g[3 * i + 1] * (v - b) + g[3 * i + 2] * (w - c)
        const weight = wa * wb * wc
        value += weight * at
        gx += weight * g[3 * i] + (a ? du : -du) * wb * wc * at
        gy += weight * g[3 * i + 1] + (b ? dv : -dv) * wa * wc * at
        gz += weight * g[3 * i + 2] + (c ? dw : -dw) * wa * wb * at
      }
      out.value = value
      out.x = m[0] * gx + m[3] * gy + m[6] * gz
      out.y = m[1] * gx + m[4] * gy + m[7] * gz
      out.z = m[2] * gx + m[5] * gy + m[8] * gz
    },
    /** Gullies side by side along `across`, a unit vector: waves about each corner, blended. */
    cut(point, across) {
      enter(point)
      const ax = m[0] * across[0] + m[1] * across[1] + m[2] * across[2]
      const ay = m[3] * across[0] + m[4] * across[1] + m[5] * across[2]
      const az = m[6] * across[0] + m[7] * across[1] + m[8] * across[2]
      const su = smooth(u)
      const sv = smooth(v)
      const sw = smooth(w)
      let even = 0
      let odd = 0
      for (let i = 0; i < 8; i++) {
        const a = i & 1
        const b = (i >> 1) & 1
        const c = i >> 2
        const weight = (a ? su : 1 - su) * (b ? sv : 1 - sv) * (c ? sw : 1 - sw)
        // Each corner's waves start from a random place near it.
        const phase = 2 * Math.PI * ((u - a - 0.5 * g[3 * i]) * ax + (v - b - 0.5 * g[3 * i + 1]) * ay + (w - c - 0.5 * g[3 * i + 2]) * az)
        even += weight * Math.cos(phase)
        odd += weight * Math.sin(phase)
      }
      // Waves that cancel out are brought back up, or gullies would fade halfway between corners.
      const scale = 1 / Math.max(0.35, Math.sqrt(even * even + odd * odd))
      out.value = even * scale
      const slope = -2 * Math.PI * odd * scale
      out.x = slope * across[0]
      out.y = slope * across[1]
      out.z = slope * across[2]
    },
  }
}

/** Bilinear over (count + 1)² nodes. */
function between(nodes: ArrayLike<number>, start: number, count: number, x: number, y: number): number {
  const c = Math.min(count - 1, Math.floor(x))
  const r = Math.min(count - 1, Math.floor(y))
  const k = start + r * (count + 1) + c
  const [s, t] = [x - c, y - r]
  return (1 - t) * ((1 - s) * nodes[k] + s * nodes[k + 1]) + t * ((1 - s) * nodes[k + count + 1] + s * nodes[k + count + 2])
}

/** How rugged the coarsest map is around each node of a grid on every face. */
function relief(radius: number, mapped: (direction: Vec3) => number): Record<CubeFace, Float32Array> {
  const reach = RELIEF_REACH / radius
  return Object.fromEntries(CUBE_FACES.map((face) => [face, Float32Array.from({ length: (RELIEF_CELLS + 1) ** 2 }, (_, i) => {
    const at = (index: number) => (index / RELIEF_CELLS) * 2 - 1
    const d = faceToDirection(face, at(i % (RELIEF_CELLS + 1)), at(Math.floor(i / (RELIEF_CELLS + 1))))
    // Around the direction, not along the face, so that faces agree on a shared edge.
    const heights = [d, ...[0, 1, 2].flatMap((axis) => [-reach, reach].map((step) => d.map((value, k) => value + (k === axis ? step : 0)) as Vec3))].map((one) => Math.max(0, mapped(one)))
    return smooth(clamp((Math.max(...heights) - Math.min(...heights) - RELIEF[0]) / (RELIEF[1] - RELIEF[0])))
  })])) as Record<CubeFace, Float32Array>
}

/** Where each layer holds real ground: 1 at the nodes whose blocks all do, or it would end in a step. */
function realGround({ layers }: MapIndex) {
  return new Map(layers.flatMap(({ samplesPerFace, real }) => {
    if (!real) return []
    const chunks = samplesPerFace / layers[0].samplesPerFace
    const has = (face: string, x: number, y: number) => {
      const blocks = real[`${face}-${Math.floor(x / REAL_BLOCKS)}-${Math.floor(y / REAL_BLOCKS)}`]
      return !!blocks && blocks[(y % REAL_BLOCKS) * REAL_BLOCKS + (x % REAL_BLOCKS)] === '1'
    }
    const nodes = new Map(Object.keys(real).map((name) => {
      const [face, cx, cy] = name.split('-')
      return [name, Float32Array.from({ length: (REAL_BLOCKS + 1) ** 2 }, (_, i) => {
        const x = Number(cx) * REAL_BLOCKS + i % (REAL_BLOCKS + 1)
        const y = Number(cy) * REAL_BLOCKS + Math.floor(i / (REAL_BLOCKS + 1))
        return Number(has(face, x, y) && has(face, x - 1, y) && has(face, x, y - 1) && has(face, x - 1, y - 1))
      })]
    }))
    return [[samplesPerFace, (face: CubeFace, u: number, v: number) => {
      const [x, y] = [(u + 1) / 2 * chunks, (v + 1) / 2 * chunks]
      const [cx, cy] = [Math.min(chunks - 1, Math.floor(x)), Math.min(chunks - 1, Math.floor(y))]
      const found = nodes.get(`${face}-${cx}-${cy}`)
      return found ? between(found, 0, REAL_BLOCKS, (x - cx) * REAL_BLOCKS, (y - cy) * REAL_BLOCKS) : 0
    }] as const]
  }))
}

/** Hills drawn from a seed where the maps hold no detail of their own, as rugged as the coarsest map is around them. */
export function openHills(radius: number, seed: number, index: MapIndex, mapped: (direction: Vec3) => number): Hills {
  const sizes = HILL_SIDES.map((side, i) => ({ ...lattice(radius, side, seed), replacedBy: REPLACED_BY[i] }))
  const ruggedness = relief(radius, mapped)
  const real = realGround(index)
  const ruggedAt = (face: CubeFace, u: number, v: number) =>
    between(ruggedness[face], 0, RELIEF_CELLS, (u + 1) / 2 * RELIEF_CELLS, (v + 1) / 2 * RELIEF_CELLS)
  return {
    rugged(direction) {
      const { face, u, v } = directionToFace(direction)
      return ruggedAt(face, u, v)
    },
    hidden(direction, smallestFeature, base) {
      if (base <= 0) return 0
      const { face, u, v } = directionToFace(direction)
      const left = sizes.reduce((sum, { side, replacedBy }, i) =>
        side < 2 * smallestFeature ? sum + SHARES[i] * side * (1 - (real.get(replacedBy)?.(face, u, v) ?? 0)) : sum, 0)
      return left * (GENTLE + (1 - GENTLE) * ruggedAt(face, u, v)) * smooth(clamp(base / 200))
    },
    height(direction, point, smallestFeature, base) {
      if (base <= 0 || sizes[0].side < 2 * smallestFeature) return 0
      const { face, u, v } = directionToFace(direction)
      const rugged = ruggedAt(face, u, v)
      const strength = GENTLE + (1 - GENTLE) * rugged
      const [ux, uy, uz] = [point[0] / radius, point[1] / radius, point[2] / radius]
      let height = 0
      let sx = 0
      let sy = 0
      let sz = 0
      let replaced = 0
      let layer = 0
      for (let i = 0; i < sizes.length; i++) {
        const { side, replacedBy, read, cut } = sizes[i]
        if (side < 2 * smallestFeature) break
        if (replacedBy !== layer) {
          layer = replacedBy
          replaced = real.get(layer)?.(face, u, v) ?? 0
        }
        if (replaced === 1) continue
        const share = 1 - replaced
        let shape: number
        let steep = 1
        if (i < MASSES) {
          // The mountains themselves: ridge lines where the random hills cross 0.
          read(point)
          const root = Math.sqrt(out.value * out.value + 0.01)
          shape = 0.6 - 1.9 * root
          steep = -1.9 * out.value / root
        } else {
          // Gullies run down the slope that the larger sizes left; level ground has none.
          const climb = Math.sqrt(sx * sx + sy * sy + sz * sz)
          if (climb < 1e-6) continue
          across[0] = (uy * sz - uz * sy) / climb
          across[1] = (uz * sx - ux * sz) / climb
          across[2] = (ux * sy - uy * sx) / climb
          cut(point, across)
          // Little near a crest, where the way down turns about within a few metres.
          steep = climb * climb / (climb * climb + 0.12)
          shape = out.value * steep
        }
        shape = Math.max(-1, Math.min(1, shape))
        const k = SHARES[i] * share
        height += k * side * shape
        // Only the slope along the ground.
        const up = out.x * ux + out.y * uy + out.z * uz
        sx += k * steep * (out.x - up * ux)
        sy += k * steep * (out.y - up * uy)
        sz += k * steep * (out.z - up * uz)
      }
      height *= strength
      // Fades towards the shore, and never digs below the sea.
      if (height > 0) return height * smooth(clamp(base / 200))
      const room = 0.8 * base
      return height * room / (room - height)
    },
  }
}
