import type { Vec3 } from '../../sim/terrain/cube'
import type { TerrainTile } from '../../sim/terrain/messages'
import { pointSpacing, TILE_SEGMENTS, TILE_STRIDE, tilePoint } from '../../sim/terrain/tile'
import { equirectangularUv } from './generatedTileSource'

const SIDE = TILE_SEGMENTS + 1
/** Vertices of the ground itself; the rest are the skirt's. */
export const SURFACE = SIDE ** 2
/** The edge vertices in order, counter-clockwise seen from above. */
const RIM = [
  ...Array.from({ length: TILE_SEGMENTS }, (_, i) => i * SIDE),
  ...Array.from({ length: TILE_SEGMENTS }, (_, i) => TILE_SEGMENTS * SIDE + i),
  ...Array.from({ length: TILE_SEGMENTS }, (_, i) => SURFACE - 1 - i * SIDE),
  ...Array.from({ length: TILE_SEGMENTS }, (_, i) => TILE_SEGMENTS - i),
]
export const TILE_VERTICES = SURFACE + RIM.length

/** Each vertex's place in the tile's bordered grid; the skirt's follow the surface's. */
const STORED = Uint16Array.from([...Array(SURFACE).keys(), ...RIM], (vertex) =>
  (Math.floor(vertex / SIDE) + 1) * TILE_STRIDE + (vertex % SIDE) + 1)

/** The triangles of every tile: 32 × 32 cells, then a wall hanging from the edge. */
export const TILE_INDEX = [
  ...Array.from({ length: TILE_SEGMENTS ** 2 }, (_, cell) => {
    // Cut from b to c, as `gridHeight` reads it.
    const a = Math.floor(cell / TILE_SEGMENTS) * SIDE + (cell % TILE_SEGMENTS)
    const [b, c, d] = [a + 1, a + SIDE, a + SIDE + 1]
    return [a, c, b, b, c, d]
  }),
  ...RIM.map((top, i) => {
    const next = (i + 1) % RIM.length
    return [RIM[next], top, SURFACE + i, RIM[next], SURFACE + i, SURFACE + next]
  }),
].flat()

/** Normals of the ground at the vertices, from the points either side of each. */
function groundNormals(directions: Float64Array, heights: Float32Array, radius: number): Float64Array {
  const normals = new Float64Array(SURFACE * 3)
  // In 64 bits and from the body's centre, so that neighbours get the very same normals.
  const difference = (from: number, to: number, axis: number) =>
    directions[to * 3 + axis] * (radius + heights[to]) - directions[from * 3 + axis] * (radius + heights[from])
  for (let vertex = 0; vertex < SURFACE; vertex++) {
    const i = STORED[vertex]
    const ax = difference(i - 1, i + 1, 0)
    const ay = difference(i - 1, i + 1, 1)
    const az = difference(i - 1, i + 1, 2)
    const dx = difference(i - TILE_STRIDE, i + TILE_STRIDE, 0)
    const dy = difference(i - TILE_STRIDE, i + TILE_STRIDE, 1)
    const dz = difference(i - TILE_STRIDE, i + TILE_STRIDE, 2)
    const x = dy * az - dz * ay
    const y = dz * ax - dx * az
    const z = dx * ay - dy * ax
    const length = Math.sqrt(x * x + y * y + z * z)
    normals[vertex * 3] = x / length
    normals[vertex * 3 + 1] = y / length
    normals[vertex * 3 + 2] = z / length
  }
  return normals
}

/** Texture positions of the vertices, without a jump inside the tile. */
function textureCoordinates(directions: Float64Array): Float64Array {
  const uv = new Float64Array(SURFACE * 2)
  const poles: number[] = []
  let least = Infinity
  let most = -Infinity
  for (let vertex = 0; vertex < SURFACE; vertex++) {
    const i = STORED[vertex] * 3
    const [u, v] = equirectangularUv([directions[i], directions[i + 1], directions[i + 2]])
    uv[vertex * 2] = u
    uv[vertex * 2 + 1] = v
    if (directions[i] === 0 && directions[i + 2] === 0) {
      poles.push(vertex)
      continue
    }
    least = Math.min(least, u)
    most = Math.max(most, u)
  }
  // Drawn tiles span a quarter turn at most, so a wider spread is the ±180° seam, where u starts
  // over. Run on past 1 instead: the texture repeats.
  if (most - least > 0.5) {
    least = Infinity
    most = -Infinity
    for (let vertex = 0; vertex < SURFACE; vertex++) {
      if (uv[vertex * 2] < 0.5) uv[vertex * 2] += 1
      if (poles.includes(vertex)) continue
      least = Math.min(least, uv[vertex * 2])
      most = Math.max(most, uv[vertex * 2])
    }
  }
  // A pole has every longitude; the middle one skews the triangles that meet there the least.
  for (const vertex of poles) uv[vertex * 2] = (least + most) / 2
  return uv
}

/** A tile's vertices. `origin` is body-fixed; `position` is measured from it, to keep its precision. */
export function tileMeshData(
  { id, heights: touched, beds, bare, parentHeights, parentError }: TerrainTile,
  radius: number,
): { origin: Vec3; attributes: Record<string, Float32Array> } {
  // Without what is built on it, which is a model of its own.
  const heights = bare ?? touched
  const directions = new Float64Array(TILE_STRIDE ** 2 * 3)
  for (let i = 0; i < TILE_STRIDE ** 2; i++) {
    const [x, y, z] = tilePoint(id, (i % TILE_STRIDE) - 1, Math.floor(i / TILE_STRIDE) - 1)
    directions[i * 3] = x
    directions[i * 3 + 1] = y
    directions[i * 3 + 2] = z
  }
  const normals = groundNormals(directions, heights, radius)
  const parentNormals = groundNormals(directions, parentHeights, radius)
  const uvs = textureCoordinates(directions)

  const middle = STORED[(SURFACE - 1) / 2]
  const origin = [0, 1, 2].map((axis) => directions[middle * 3 + axis] * (radius + heights[middle])) as Vec3
  // Deep enough to cover the most a neighbour's ground can differ, blended or at another level.
  const depth = parentError + pointSpacing(radius, id.lod)

  const position = new Float32Array(TILE_VERTICES * 3)
  const up = new Float32Array(TILE_VERTICES * 3)
  const parentDrop = new Float32Array(TILE_VERTICES)
  const normal = new Float32Array(TILE_VERTICES * 3)
  const parentNormal = new Float32Array(TILE_VERTICES * 3)
  const uv = new Float32Array(TILE_VERTICES * 2)
  const height = new Float32Array(TILE_VERTICES)
  const overWater = new Float32Array(TILE_VERTICES)
  for (let vertex = 0; vertex < TILE_VERTICES; vertex++) {
    const source = vertex < SURFACE ? vertex : RIM[vertex - SURFACE]
    const i = STORED[vertex]
    const reach = radius + heights[i] - (vertex < SURFACE ? 0 : depth)
    // The parent has a vertex at every other point. Between two of them it is lit by their average,
    // along the same line its triangles are cut, which these steps lead to.
    const step = (Math.floor(source / SIDE) % 2) * SIDE - ((source % SIDE) % 2)
    parentDrop[vertex] = heights[i] - parentHeights[i]
    height[vertex] = heights[i]
    overWater[vertex] = (beds ?? heights)[i]
    for (let axis = 0; axis < 3; axis++) {
      const to = vertex * 3 + axis
      const from = source * 3 + axis
      position[to] = directions[i * 3 + axis] * reach - origin[axis]
      up[to] = directions[i * 3 + axis]
      normal[to] = normals[from]
      parentNormal[to] = (parentNormals[from - step * 3] + parentNormals[from + step * 3]) / 2
    }
    uv[vertex * 2] = uvs[source * 2]
    uv[vertex * 2 + 1] = uvs[source * 2 + 1]
  }
  return { origin, attributes: { position, up, parentDrop, normal, parentNormal, uv, height, overWater } }
}

/** Numbers per vertex of each attribute, in the order `packTile` lays them out. */
export const TILE_LAYOUT = { position: 3, parentDrop: 1, up: 3, slot: 1, normal: 3, parentNormal: 3, uv: 2, height: 1, overWater: 1 }
export const VERTEX_NUMBERS = 18

export interface PackedTile {
  origin: Vec3
  /** Metres from the origin to the farthest vertex. */
  reach: number
  /** One vertex after another; `slot` is left at 0 for whoever draws the tile. */
  vertices: Float32Array
}

export function packTile(tile: TerrainTile, radius: number): PackedTile {
  const { origin, attributes } = tileMeshData(tile, radius)
  const vertices = new Float32Array(TILE_VERTICES * VERTEX_NUMBERS)
  let offset = 0
  for (const [name, size] of Object.entries(TILE_LAYOUT)) {
    const values = attributes[name]
    if (values) for (let i = 0; i < values.length; i++) vertices[Math.floor(i / size) * VERTEX_NUMBERS + offset + (i % size)] = values[i]
    offset += size
  }
  let reach = 0
  const { position } = attributes
  for (let i = 0; i < position.length; i += 3) reach = Math.max(reach, Math.hypot(position[i], position[i + 1], position[i + 2]))
  return { origin, reach, vertices }
}
