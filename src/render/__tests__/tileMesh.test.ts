/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it } from 'vitest'
import manifest from '../../../public/data/bodies/moon/manifest.json'
import { CUBE_FACES, faceToDirection, tileAt, tileChildren, tileKey, tileParent } from '../../sim/terrain/cube'
import type { CubeFace, TileId, Vec3 } from '../../sim/terrain/cube'
import { openGround } from '../../sim/terrain/ground'
import type { BodyManifest } from '../../sim/terrain/ground'
import type { TerrainTile } from '../../sim/terrain/messages'
import { buildTile, gridHeight, pointSpacing, TILE_SEGMENTS, tilePoint } from '../../sim/terrain/tile'
import { airlessBrightness } from '../lighting'
import { parentBlend, sharedTileIndex, tileMeshData } from '../terrain/tileMesh'

const RADIUS = manifest.physics.radius
const SIDE = TILE_SEGMENTS + 1
const SURFACE = SIDE ** 2

type Mesh = ReturnType<typeof tileMeshData>
const at = (mesh: Mesh, name: string, vertex: number) =>
  [...mesh.attributes[name].subarray(vertex * 3, vertex * 3 + 3)] as Vec3
const plus = (a: Vec3, b: Vec3, scale = 1) => a.map((value, k) => value + b[k] * scale) as Vec3
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const distance = (a: Vec3, b: Vec3) => Math.hypot(...plus(a, b, -1))
/** Rounding of a float32 as large as the tile, or 1 mm where that is more. */
const rounding = (lod: number) => Math.max(0.001, pointSpacing(RADIUS, lod) * TILE_SEGMENTS * 1e-7)

async function builder(manifest: BodyManifest) {
  const ground = await openGround('moon', manifest, async (path) => new Uint8Array(await readFile(`public${path}`)).buffer)
  const held = new Map<string, TerrainTile>()
  return async function build(id: TileId): Promise<TerrainTile> {
    const key = tileKey(id, ground.version)
    let tile = held.get(key)
    if (!tile) {
      const above = tileParent(id)
      const parent = above && await build(above)
      await ground.prepare(id, 2 * pointSpacing(RADIUS, id.lod))
      tile = buildTile(ground, id, parent)
      held.set(key, tile)
    }
    return tile
  }
}

describe('terrain tile meshes', () => {
  let build: Awaited<ReturnType<typeof builder>>
  beforeAll(async () => { build = await builder(manifest) })
  const somewhere = (n: number, lod: number) =>
    tileAt('moon', faceToDirection(CUBE_FACES[n % 6], Math.sin(n * 7.1), Math.sin(n * 3.7)), lod)

  it('puts vertices where the ground is', async () => {
    for (let lod = 2; lod <= 16; lod++) {
      const tile = await build(somewhere(lod, lod))
      const mesh = tileMeshData(tile, RADIUS)
      for (let vertex = 0; vertex < SURFACE; vertex++) {
        const [column, row] = [vertex % SIDE, Math.floor(vertex / SIDE)]
        const up = tilePoint(tile.id, column, row)
        const ground = up.map((value) => value * (RADIUS + gridHeight(tile.heights, column, row))) as Vec3
        expect(distance(plus(mesh.origin, at(mesh, 'position', vertex)), ground)).toBeLessThan(rounding(lod))
        expect(at(mesh, 'up', vertex)).toEqual(up.map(Math.fround))
      }
    }
  })

  it('has matching points and normals on both sides of a tile edge, across faces too', async () => {
    let faces = 0
    for (let n = 0; n < 45; n++) {
      const lod = 2 + (n % 15)
      const last = 2 ** lod - 1
      const id = somewhere(n, lod)
      // A third in the middle of a face, the rest along its edges and at its corners.
      if (n % 3) id.x = n % 2 ? last : 0
      if (n % 3 === 2) id.y = n % 4 < 2 ? last : 0
      const mesh = tileMeshData(await build(id), RADIUS)
      const half = SIDE / 2
      for (const [column, row] of [[-0.01, half], [TILE_SEGMENTS + 0.01, half], [half, -0.01], [half, TILE_SEGMENTS + 0.01]]) {
        const other = await build(tileAt('moon', tilePoint(id, column, row), lod))
        if (other.id.face !== id.face) faces++
        const theirs = tileMeshData(other, RADIUS)
        const vertices = new Map(Array.from({ length: SURFACE }, (_, vertex) => [at(theirs, 'up', vertex).map((value) => value + 0).join(), vertex]))
        let shared = 0
        for (let vertex = 0; vertex < SURFACE; vertex++) {
          const match = vertices.get(at(mesh, 'up', vertex).map((value) => value + 0).join())
          if (match === undefined) continue
          shared++
          // The same point, rounded only by its distance from this tile's own origin.
          const [x, y] = [match % SIDE, Math.floor(match / SIDE)]
          const point = tilePoint(other.id, x, y).map((value) => value * (RADIUS + gridHeight(other.heights, x, y)))
          expect(at(mesh, 'position', vertex)).toEqual(point.map((value, k) => Math.fround(value - mesh.origin[k])))
          for (const name of ['normal', 'parentNormal']) {
            for (const [k, value] of at(mesh, name, vertex).entries()) expect(Math.abs(value - at(theirs, name, match)[k])).toBe(0)
          }
        }
        expect(shared).toBe(SIDE)
      }
    }
    expect(faces).toBeGreaterThan(20)
  })

  it('has the slope of its triangles in its normals', async () => {
    const tile = await build(somewhere(1, 12))
    const mesh = tileMeshData(tile, RADIUS)
    for (let row = 1; row < TILE_SEGMENTS; row++) {
      for (let column = 1; column < TILE_SEGMENTS; column++) {
        const vertex = row * SIDE + column
        const across = plus(at(mesh, 'position', vertex + 1), at(mesh, 'position', vertex - 1), -1)
        const down = plus(at(mesh, 'position', vertex + SIDE), at(mesh, 'position', vertex - SIDE), -1)
        const slope = cross(down, across)
        expect(dot(slope, at(mesh, 'normal', vertex)) / Math.hypot(...slope)).toBeCloseTo(1, 5)
      }
    }
  })

  it('sits on the parent surface when fully blended', async () => {
    for (let n = 0; n < 7; n++) {
      const parent = await build(somewhere(n, 2 + 2 * n))
      const theirs = tileMeshData(parent, RADIUS)
      for (const id of tileChildren(parent.id)) {
        const tile = await build(id)
        const mesh = tileMeshData(tile, RADIUS)
        for (let vertex = 0; vertex < SURFACE; vertex++) {
          const [column, row] = [vertex % SIDE, Math.floor(vertex / SIDE)]
          const blended = plus(plus(mesh.origin, at(mesh, 'position', vertex)), at(mesh, 'up', vertex), -mesh.attributes.parentDrop[vertex])
          const [x, y] = [(id.x % 2) * TILE_SEGMENTS + column, (id.y % 2) * TILE_SEGMENTS + row]
          const surface = tilePoint(id, column, row).map((value) => value * (RADIUS + gridHeight(parent.heights, x / 2, y / 2))) as Vec3
          expect(distance(blended, surface)).toBeLessThan(2 * rounding(parent.id.lod))
          // The parent's own vertices at the ends of the line this point halves; the same one twice if on a vertex.
          const ends = [Math.floor(y / 2) * SIDE + Math.ceil(x / 2), Math.ceil(y / 2) * SIDE + Math.floor(x / 2)]
          const lit = plus(at(theirs, 'normal', ends[0]), at(theirs, 'normal', ends[1])).map((value) => value / 2) as Vec3
          expect(distance(at(mesh, 'parentNormal', vertex), lit)).toBeLessThan(0.002)
        }
      }
    }
  })

  it.each(CUBE_FACES)('draws the triangles that heights are read from, facing out, on %s', async (face: CubeFace) => {
    const tile = await build({ bodyId: 'moon', face, lod: 3, x: 5, y: 2 })
    const mesh = tileMeshData(tile, RADIUS)
    const index = sharedTileIndex().array
    const cells = TILE_SEGMENTS ** 2 * 6
    expect(index).toHaveLength(cells + 4 * TILE_SEGMENTS * 6)
    const middle = tilePoint(tile.id, TILE_SEGMENTS / 2, TILE_SEGMENTS / 2)
    const area = new Set<string>()
    for (let i = 0; i < index.length; i += 3) {
      const corners = [...index.slice(i, i + 3)]
      const [a, b, c] = corners.map((vertex) => at(mesh, 'position', vertex))
      const facing = cross(plus(b, a, -1), plus(c, a, -1))
      if (i >= cells) {
        const edge = at(mesh, 'up', corners[0])
        expect(dot(facing, plus(edge, middle, -dot(edge, middle)))).toBeGreaterThan(0)
        continue
      }
      expect(dot(facing, middle)).toBeGreaterThan(0)
      const [column, row] = [corners.reduce((sum, vertex) => sum + (vertex % SIDE), 0) / 3, corners.reduce((sum, vertex) => sum + Math.floor(vertex / SIDE), 0) / 3]
      area.add(`${column},${row}`)
      const height = corners.reduce((sum, vertex) => sum + gridHeight(tile.heights, vertex % SIDE, Math.floor(vertex / SIDE)), 0) / 3
      expect(gridHeight(tile.heights, column, row)).toBeCloseTo(height, 2)
    }
    expect(area.size).toBe(cells / 3)
  })

  it('hangs a skirt below its whole edge', async () => {
    const tile = await build(somewhere(4, 9))
    const { attributes } = tileMeshData(tile, RADIUS)
    const mesh = { origin: [0, 0, 0] as Vec3, attributes }
    const index = sharedTileIndex().array
    const depth = tile.parentError + pointSpacing(RADIUS, 9)
    const pairs = new Map<number, number>()
    for (let i = TILE_SEGMENTS ** 2 * 6; i < index.length; i += 6) pairs.set(index[i + 1], index[i + 2])
    expect(pairs.size).toBe(4 * TILE_SEGMENTS)
    expect(new Set(pairs.values()).size).toBe(4 * TILE_SEGMENTS)
    for (const [top, bottom] of pairs) {
      expect(bottom).toBeGreaterThanOrEqual(SURFACE)
      expect([0, TILE_SEGMENTS].includes(top % SIDE) || top < SIDE || top >= SURFACE - SIDE).toBe(true)
      expect(distance(plus(at(mesh, 'position', top), at(mesh, 'up', top), -depth), at(mesh, 'position', bottom))).toBeLessThan(0.003)
      for (const name of ['up', 'normal', 'parentNormal']) expect(at(mesh, name, bottom)).toEqual(at(mesh, name, top))
      expect(attributes.parentDrop[bottom]).toBe(attributes.parentDrop[top])
      expect(attributes.uv.slice(bottom * 2, bottom * 2 + 2)).toEqual(attributes.uv.slice(top * 2, top * 2 + 2))
    }
  })

  it.each(['py', 'ny'] as const)('gives the %s pole the middle of each tile\u2019s longitudes', async (face) => {
    for (const lod of [2, 9]) {
      const middle = 2 ** (lod - 1)
      const poles: number[] = []
      for (const [x, y] of [[middle - 1, middle - 1], [middle, middle - 1], [middle - 1, middle], [middle, middle]]) {
        const { uv, up } = tileMeshData(await build({ bodyId: 'moon', face, lod, x, y }), RADIUS).attributes
        const others: number[] = []
        for (let vertex = 0; vertex < SURFACE; vertex++) {
          if (up[vertex * 3] === 0 && up[vertex * 3 + 2] === 0) {
            poles.push(uv[vertex * 2])
            expect(uv[vertex * 2 + 1]).toBe(face === 'py' ? 1 : 0)
          } else others.push(uv[vertex * 2])
        }
        expect(others).toHaveLength(SURFACE - 1)
        expect(Math.max(...others) - Math.min(...others)).toBeCloseTo(0.25, 6)
        expect(poles.at(-1)).toBeCloseTo((Math.max(...others) + Math.min(...others)) / 2, 6)
      }
      expect(poles.sort()).toEqual([0.125, 0.375, 0.625, 0.875])
    }
  })

  it('runs longitude on across the seam', async () => {
    // Longitude wraps at -x, which is the middle of the nx face.
    for (const x of [1, 2]) {
      const { uv, up } = tileMeshData(await build({ bodyId: 'moon', face: 'nx', lod: 2, x, y: 1 }), RADIUS).attributes
      const all = Array.from({ length: SURFACE }, (_, vertex) => uv[vertex * 2])
      expect(Math.max(...all) - Math.min(...all)).toBeLessThan(0.1)
      for (const [vertex, u] of all.entries()) {
        const longitude = u * 2 * Math.PI
        const flat = Math.hypot(up[vertex * 3], up[vertex * 3 + 2])
        expect(-Math.cos(longitude) * flat).toBeCloseTo(up[vertex * 3], 5)
        expect(Math.sin(longitude) * flat).toBeCloseTo(up[vertex * 3 + 2], 5)
      }
    }
  })

  it('is a plain ball where there is no terrain', async () => {
    const flat = await builder({ physics: { radius: RADIUS } })
    for (const lod of [2, 10]) {
      const tile = await flat(somewhere(2, lod))
      const mesh = tileMeshData(tile, RADIUS)
      expect(mesh.attributes.parentDrop.every((drop) => drop === 0)).toBe(true)
      for (let vertex = 0; vertex < SURFACE; vertex++) {
        expect(Math.hypot(...plus(mesh.origin, at(mesh, 'position', vertex)))).toBeCloseTo(RADIUS, 1)
        expect(distance(at(mesh, 'normal', vertex), at(mesh, 'up', vertex))).toBeLessThan(1e-3)
        expect(distance(at(mesh, 'parentNormal', vertex), at(mesh, 'up', vertex))).toBeLessThan(1e-3)
      }
    }
  })
})

describe('parentBlend', () => {
  const err = 0.002

  it('shows its own ground where its children replace it, and the parent\'s where that does', () => {
    for (const heightError of [10, 50, 70, 89]) {
      const tile = { heightError, parentError: 100 }
      const { takeover, factor } = parentBlend(tile, heightError / err, err)
      expect(takeover).toBeCloseTo(100 / err, 6)
      expect(factor).toBeCloseTo(0, 12)
      expect(parentBlend(tile, takeover, err).factor).toBe(1)
      const between = parentBlend(tile, (heightError / err + 0.95 * takeover) / 2, err).factor
      expect(between).toBeCloseTo(0.5, 6)
    }
  })

  it('still becomes its parent when both are as wrong, over the little distance there is', () => {
    const at = (share: number) => parentBlend({ heightError: 100, parentError: 100 }, share * 100 / err, err).factor
    expect(at(0.89)).toBe(0)
    expect(at(0.925)).toBeCloseTo(0.5, 6)
    expect(at(0.96)).toBe(1)
  })

  it('stays finite without error', () => {
    for (const distance of [0, 0.5, 1e6]) {
      const { takeover, factor } = parentBlend({ heightError: 0, parentError: 0 }, distance, err)
      expect(takeover).toBe(1)
      expect(factor).toBeGreaterThanOrEqual(0)
      expect(factor).toBeLessThanOrEqual(1)
    }
  })
})

describe('airlessBrightness', () => {
  it('is dark at night, full under the sun, and shows a 10° slope at noon', () => {
    expect(airlessBrightness(0, 1)).toBe(0)
    expect(airlessBrightness(1, 1)).toBeCloseTo(1, 6)
    expect(airlessBrightness(Math.cos(0.6), 1)).toBeGreaterThan(airlessBrightness(Math.cos(0.77), 1) * 1.05)
  })

  it('stays finite and dark where both cosines are 0 or less', () => {
    expect(airlessBrightness(0, 0)).toBe(0)
    expect(airlessBrightness(-0.4, -0.2)).toBe(0)
  })
})
