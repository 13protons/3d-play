import { craterGrid, mix } from './craters.ts'
import { CUBE_FACES, directionToFace, faceToDirection } from './cube.ts'
import type { CubeFace, Vec3 } from './cube'
import type { MapIndex } from './mapLayers'

/** Sides in metres of the cubes of each size of hill: a hill and its valley are about two cubes across. */
export const HILL_SIDES = [15360, 7680, 3840, 1920, 960, 480, 240, 120, 60]
/** The most one size raises or digs in the most rugged country, per metre of its cubes' side. */
export const HILL = 0.1
/** Most metres per metre that all sizes together were found to climb, with room to spare; hills.test.ts checks it. */
export const HILL_SLOPE = 1.5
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

const smooth = (t: number) => t * t * (3 - 2 * t)
const clamp = (t: number) => Math.max(0, Math.min(1, t))

export interface Hills {
  /** What hills add to ground that the maps put at `mapped`. */
  height(direction: Vec3, point: Vec3, smallestFeature: number, mapped: number): number
  /** 0 to 1; changes by at most `spacing / 40 km` or so between points. */
  rugged(direction: Vec3): number
}

type Lattice = ReturnType<typeof craterGrid> & { read: (point: Vec3) => void }
/** What a lattice's `read` leaves: the value, about -1 to 1, and its slopes along x, y and z per side. */
const out = { value: 0, x: 0, y: 0, z: 0 }

function lattice(radius: number, size: number, seed: number): Lattice {
  const grid = craterGrid(radius, size / 1.5, seed ^ 0x48494c4c)
  const { turn: m, shift, side } = grid
  let ix = NaN
  let iy = NaN
  let iz = NaN
  const g = new Float64Array(24)
  const read = ([px, py, pz]: Vec3) => {
    const x = (m[0] * px + m[1] * py + m[2] * pz + shift) / side
    const y = (m[3] * px + m[4] * py + m[5] * pz + shift) / side
    const z = (m[6] * px + m[7] * py + m[8] * pz + shift) / side
    const [fx, fy, fz] = [Math.floor(x), Math.floor(y), Math.floor(z)]
    if (fx !== ix || fy !== iy || fz !== iz) {
      ix = fx
      iy = fy
      iz = fz
      for (let i = 0; i < 8; i++) {
        const random = mix(mix(mix(grid.seed ^ (ix + (i & 1))) ^ (iy + ((i >> 1) & 1))) ^ (iz + (i >> 2)))
        // A slope drawn from a cube: ten bits for each axis.
        for (let k = 0; k < 3; k++) g[3 * i + k] = ((random >>> (10 * k)) & 1023) / 511.5 - 1
      }
    }
    const [u, v, w] = [x - ix, y - iy, z - iz]
    const [su, sv, sw] = [smooth(u), smooth(v), smooth(w)]
    const [du, dv, dw] = [6 * u * (1 - u), 6 * v * (1 - v), 6 * w * (1 - w)]
    let value = 0
    let gx = 0
    let gy = 0
    let gz = 0
    for (let i = 0; i < 8; i++) {
      const [a, b, c] = [i & 1, (i >> 1) & 1, i >> 2]
      const [wa, wb, wc] = [a ? su : 1 - su, b ? sv : 1 - sv, c ? sw : 1 - sw]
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
  }
  return { ...grid, read }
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
    height(direction, point, smallestFeature, base) {
      if (base <= 0 || sizes[0].side < 2 * smallestFeature) return 0
      const { face, u, v } = directionToFace(direction)
      const rugged = ruggedAt(face, u, v)
      const strength = GENTLE + (1 - GENTLE) * rugged
      let height = 0
      let [sx, sy, sz] = [0, 0, 0]
      let replaced = 0
      let layer = 0
      for (const { side, replacedBy, read } of sizes) {
        if (side < 2 * smallestFeature) break
        if (replacedBy !== layer) {
          layer = replacedBy
          replaced = real.get(layer)?.(face, u, v) ?? 0
        }
        if (replaced === 1) continue
        const share = 1 - replaced
        read(point)
        // Steep ground of the larger sizes stays smooth, as if worn, and the smaller ones gather on the level.
        sx += share * out.x
        sy += share * out.y
        sz += share * out.z
        const worn = 1 / (1 + 0.6 * (sx * sx + sy * sy + sz * sz))
        // Rugged country has sharp ridges, gentle country round hills.
        const ridge = 0.5 - 1.5 * Math.sqrt(out.value * out.value + 0.002)
        const shape = out.value + rugged * (ridge - out.value)
        height += HILL * side * strength * share * worn * Math.max(-1, Math.min(1, shape))
      }
      // Fades towards the shore, and never digs below the sea.
      if (height > 0) return height * smooth(clamp(base / 200))
      const room = 0.8 * base
      return height * room / (room - height)
    },
  }
}
