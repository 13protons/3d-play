/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import manifest from '../../../../public/data/bodies/moon/manifest.json'
import { CUBE_FACES, faceToDirection, tileAt, tileChildren, tileKey, tileParent } from '../cube'
import type { TileId, Vec3 } from '../cube'
import { openGround, SAMPLE_REACH } from '../ground'
import type { Ground } from '../ground'
import type { LoadBytes } from '../mapLayers'
import type { TerrainTile } from '../messages'
import { buildTile, gridHeight, pointSpacing, TILE_SEGMENTS, TILE_STRIDE, tilePoint } from '../tile'

// Building real tiles is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

const load: LoadBytes = async (path) => new Uint8Array(await readFile(`public${path}`)).buffer
const RADIUS = manifest.physics.radius
const FINEST = 16
/**
 * How far a tile's heightError may fall short of the real gap. It counts half the deepest crater
 * still to come, and others can add to that. Over 1680 tiles the worst was 3.0, and 98% were under 2.
 */
const UNDERSTATED = 3.2

/** Deterministic noise, so failures repeat. */
const noise = (n: number) => {
  const value = Math.sin(n * 12.9898) * 43758.5453
  return value - Math.floor(value)
}
const point = (n: number): Vec3 => faceToDirection(CUBE_FACES[n % 6], noise(n) * 2 - 1, noise(n + 0.5) * 2 - 1)

/** Builds tiles the way the server will: chunks first, parents before children. */
function builder(ground: Ground) {
  const held = new Map<string, TerrainTile>()
  return async function build(id: TileId): Promise<TerrainTile> {
    const key = tileKey(id, ground.version)
    let tile = held.get(key)
    if (!tile) {
      const above = tileParent(id)
      const parent = above && await build(above)
      await ground.prepare(id, 2 * pointSpacing(ground.radius, id.lod))
      tile = buildTile(ground, id, parent)
      held.set(key, tile)
    }
    return tile
  }
}

/** Maps of a perfectly smooth ball, whose range adds no room that could hide a short one for craters. */
const smooth: LoadBytes = async (path) => {
  if (path.endsWith('index.json')) {
    const index = { version: 'smooth', radius: RADIUS, lowest: 0, highest: 0, layers: [{ samplesPerFace: 8, chunks: 'all' }] }
    return new TextEncoder().encode(JSON.stringify(index)).buffer
  }
  const zeros = new Blob([new Uint8Array(2 * 11 * 11)]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Response(zeros).arrayBuffer()
}

/** Most metres found between the tile's flat triangles and the finest ground, the sphere's curve included. */
async function sampledGap(ground: Ground, tile: TerrainTile): Promise<number> {
  const finest = 2 * pointSpacing(ground.radius, FINEST)
  await ground.prepare(tile.id, finest)
  const corner = (column: number, row: number) => {
    const scale = ground.radius + gridHeight(tile.heights, column, row)
    return tilePoint(tile.id, column, row).map((value) => value * scale)
  }
  let most = 0
  for (let i = 0; i < 2 * TILE_SEGMENTS ** 2; i++) {
    const cell = i >> 1
    const [column, row] = [cell % TILE_SEGMENTS, Math.floor(cell / TILE_SEGMENTS)]
    const last = i % 2 ? corner(column + 1, row + 1) : corner(column, row)
    const [b, c] = [corner(column + 1, row), corner(column, row + 1)]
    // The middle of the triangle, the middle of the diagonal, and two points of its own.
    const spots = [[1 / 3, 1 / 3], [0, 0.5], [noise(i) / 2, noise(i + 0.3) / 2], [noise(i + 0.6), 0]]
    for (const [toLast, toB] of spots) {
      const at = last.map((value, k) => value * toLast + b[k] * toB + c[k] * (1 - toLast - toB)) as Vec3
      most = Math.max(most, Math.abs(Math.hypot(...at) - ground.radius - ground.height(at, finest)))
    }
  }
  return most
}

/** The points inside the tile, without the border. */
const inner = (heights: Float32Array) => heights.filter((_, i) => {
  const [column, row] = [i % TILE_STRIDE, Math.floor(i / TILE_STRIDE)]
  return column > 0 && column < TILE_STRIDE - 1 && row > 0 && row < TILE_STRIDE - 1
})

describe('terrain tiles', () => {
  let ground: Ground
  let build: ReturnType<typeof builder>
  beforeAll(async () => {
    ground = await openGround('moon', manifest, load)
    build = builder(ground)
  })

  it('agrees with its neighbours along shared edges, across faces too', async () => {
    const edge = (tile: TerrainTile) => Array.from({ length: 4 * TILE_SEGMENTS }, (_, n) => {
      const along = n % TILE_SEGMENTS
      const [column, row] = [[along, 0], [TILE_SEGMENTS, along], [TILE_SEGMENTS - along, TILE_SEGMENTS], [0, TILE_SEGMENTS - along]][Math.floor(n / TILE_SEGMENTS)]
      return { at: tilePoint(tile.id, column, row), height: gridHeight(tile.heights, column, row) }
    })
    let faces = 0
    for (let n = 0; n < 45; n++) {
      const lod = 2 + (n % 15)
      const last = 2 ** lod - 1
      const id = tileAt('moon', point(n), lod)
      // A third in the middle of a face, the rest along its edges and at its corners.
      if (n % 3) id.x = n % 2 ? last : 0
      if (n % 3 === 2) id.y = n % 4 < 2 ? last : 0
      const tile = await build(id)
      const half = TILE_SEGMENTS / 2
      for (const [column, row] of [[-0.01, half], [TILE_SEGMENTS + 0.01, half], [half, -0.01], [half, TILE_SEGMENTS + 0.01]]) {
        const other = await build(tileAt('moon', tilePoint(id, column, row), lod))
        if (other.id.face !== id.face) faces++
        const theirs = edge(other)
        let shared = 0
        for (const { at, height } of edge(tile)) {
          const match = theirs.find((their) => Math.hypot(...at.map((value, i) => value - their.at[i])) < 1e-9)
          if (!match) continue
          shared++
          expect(Math.abs(height - match.height)).toBeLessThan(1e-3)
        }
        expect(shared).toBe(TILE_SEGMENTS + 1)
      }
    }
    expect(faces).toBeGreaterThan(20)
  }, 20_000)

  it('gives the parent surface exactly, on the parent\u2019s own triangles', async () => {
    for (let n = 0; n < 8; n++) {
      const parent = await build(tileAt('moon', point(n), 1 + 2 * n))
      for (const id of tileChildren(parent.id)) {
        const { parentHeights, parentError } = await build(id)
        expect(parentError).toBe(parent.heightError)
        const theirs = (column: number, row: number) => parent.heights[(row + 1) * TILE_STRIDE + column + 1]
        for (let row = -1; row <= TILE_SEGMENTS + 1; row++) {
          for (let column = -1; column <= TILE_SEGMENTS + 1; column++) {
            const x = (id.x % 2) * TILE_SEGMENTS + column
            const y = (id.y % 2) * TILE_SEGMENTS + row
            const [left, right, top, bottom] = [Math.floor(x / 2), Math.ceil(x / 2), Math.floor(y / 2), Math.ceil(y / 2)]
            // On a parent's point, halfway along one of its edges, or on the diagonal from b to c.
            const expected = (theirs(right, top) + theirs(left, bottom)) / 2
            expect(parentHeights[(row + 1) * TILE_STRIDE + column + 1]).toBe(Math.fround(expected))
          }
        }
      }
    }
  })

  it('reads heights on the triangles a, c, b and b, c, d', () => {
    const heights = new Float32Array(TILE_STRIDE ** 2)
    const start = 6 * TILE_STRIDE + 4 // column 3, row 5
    heights.set([1, 2], start)
    heights.set([4, 9], start + TILE_STRIDE)
    expect([gridHeight(heights, 3, 5), gridHeight(heights, 4, 5), gridHeight(heights, 3, 6), gridHeight(heights, 4, 6)]).toEqual([1, 2, 4, 9])
    expect(gridHeight(heights, 3.25, 5.25)).toBe(2)
    expect(gridHeight(heights, 3.5, 5.5)).toBe(3)
    expect(gridHeight(heights, 3.75, 5.75)).toBe(6)
    heights[TILE_STRIDE ** 2 - 1] = 7
    expect(gridHeight(heights, TILE_SEGMENTS + 1, TILE_SEGMENTS + 1)).toBe(7)
  })

  it('states a ceiling no descendant exceeds', async () => {
    for (let n = 0; n < 20; n++) {
      const top = await build(tileAt('moon', point(n), n % (FINEST - 1)))
      const check = async (id: TileId, levels: number) => {
        const tile = await build(id)
        for (const height of inner(tile.heights)) {
          if (height > top.maxHeight || height < top.minHeight) expect.fail(`${height} at ${tile.key} is outside ${top.key}`)
        }
        if (levels) for (const child of tileChildren(id)) await check(child, levels - 1)
      }
      await check(top.id, 2)
    }
  })

  it.each([['the Moon', load], ['craters alone', smooth]])('keeps every rim and pit of %s in bounds, down to the finest level', async (_, from) => {
    const ground = await openGround('moon', manifest, from)
    const build = builder(ground)
    let between = 0
    for (let n = 0; n < 36; n++) {
      const lod = 8 + (n % 9)
      const { id, heights, minHeight, maxHeight } = await build(tileAt('moon', point(n + 100), lod))
      const highest = Math.max(...inner(heights))
      const features = Array.from({ length: FINEST - lod + 1 }, (_, k) => 2 * pointSpacing(RADIUS, lod + k))
      for (const side of [1, -1]) {
        const extreme = (column: number, row: number) => {
          const at = tilePoint(id, column, row)
          return Math.max(...features.map((feature) => side * ground.height(at, feature)))
        }
        // Climb from the best points of a sweep, in ever smaller steps, onto the crest between them.
        const sweep = Array.from({ length: 65 * 65 }, (_, i) => {
          const [column, row] = [(i % 65) / 2, Math.floor(i / 65) / 2]
          return { column, row, height: extreme(column, row) }
        }).sort((a, b) => b.height - a.height)
        for (let best of sweep.slice(0, 5)) {
          for (let step = 0.25; step * pointSpacing(RADIUS, lod) > 0.01; step /= 2) {
            const { column: x, row: y } = best
            for (let i = 0; i < 25; i++) {
              const [column, row] = [x + ((i % 5) - 2) * step, y + (Math.floor(i / 5) - 2) * step]
                .map((value) => Math.min(TILE_SEGMENTS, Math.max(0, value)))
              const height = extreme(column, row)
              if (height > best.height) best = { column, row, height }
            }
          }
          if (side > 0) expect(best.height).toBeLessThanOrEqual(maxHeight)
          else expect(-best.height).toBeGreaterThanOrEqual(minHeight)
          if (side > 0 && best.height > highest + 0.01) between++
        }
      }
      // Tight enough to be of use at the level contact is checked at.
      if (lod === FINEST) expect(maxHeight - highest).toBeLessThan(6)
    }
    expect(between).toBeGreaterThan(50)
  }, 60_000)

  describe.each([['the Moon', load], ['craters alone', smooth]])('height error on %s', (_, from) => {
    let ground: Ground
    let build: ReturnType<typeof builder>
    beforeAll(async () => {
      ground = await openGround('moon', manifest, from)
      build = builder(ground)
    })

    it('never rises from parent to child, nor drops below the craters still to come', async () => {
      for (let n = 0; n < 40; n++) {
        for (let id = tileAt('moon', point(n + 200), FINEST); id.lod > 0; id = tileParent(id)!) {
          const { heightError, parentError } = await build(id)
          expect(parentError).toBe((await build(tileParent(id)!)).heightError)
          expect(heightError).toBeLessThanOrEqual(parentError)
          // Sizes run 8192, 4096 and so on to 8; one is drawn from four times the spacing.
          let next = 8192
          while (next >= 4 * pointSpacing(RADIUS, id.lod)) next /= 2
          expect(heightError).toBeGreaterThanOrEqual(next < 8 ? 0 : 0.06 * next)
        }
      }
    })

    it('is not far below the real gap to the finest ground', async () => {
      const tiles: TileId[] = [
        { bodyId: 'moon', face: 'px', lod: 15, x: 8695, y: 26297 },
        { bodyId: 'moon', face: 'pz', lod: 9, x: 469, y: 429 },
        ...Array.from({ length: 70 }, (_, n) => tileAt('moon', point(n + 300), 2 + (n % 14))),
      ]
      for (const id of tiles) {
        const tile = await build(id)
        const gap = await sampledGap(ground, tile)
        expect(gap / tile.heightError, `${tile.key} is ${gap} m off`).toBeLessThan(UNDERSTATED)
      }
    }, 20_000)
  })

  it('splits a smooth ball for its curve alone', async () => {
    const ball = await openGround('ball', { physics: { radius: RADIUS } }, load)
    const build = builder(ball)
    for (let lod = 0; lod < 6; lod++) {
      const tile = await build(tileAt('ball', point(1), lod))
      const sag = await sampledGap(ball, tile)
      expect(sag).toBeGreaterThan(0)
      // Cells in a face's corners have diagonals that sag a third more than a square cell's.
      expect(tile.heightError).toBeGreaterThan(0.74 * sag)
    }
  })

  it('has a point within reach of all its ground', () => {
    let worst = 0
    for (const lod of [2, 6, 11, 16]) {
      const last = 2 ** lod - 1
      const middle = 2 ** (lod - 1)
      for (const [x, y] of [[middle, middle], [0, middle], [middle, last], [0, 0], [last, 0]]) {
        const id: TileId = { bodyId: 'moon', face: 'px', lod, x, y }
        for (const [column, row] of [[0, 0], [31, 0], [0, 31], [31, 31], [15, 15]]) {
          const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([i, j]) => tilePoint(id, column + i, row + j))
          for (let i = 0; i <= 256; i++) {
            const at = tilePoint(id, column + (i % 17) / 16, row + Math.floor(i / 17) / 16)
            const nearest = Math.min(...corners.map((corner) => Math.hypot(...at.map((value, k) => value - corner[k]))))
            worst = Math.max(worst, nearest * RADIUS / pointSpacing(RADIUS, lod))
          }
        }
      }
    }
    expect(worst).toBeLessThan(SAMPLE_REACH)
    // Square cells at the middle of a face are the worst, so the test did look there.
    expect(worst).toBeGreaterThan(0.7)
  })

  it('keeps its floor under the middle of its flat triangles', async () => {
    const flat = await openGround('ball', { physics: { radius: RADIUS } }, load)
    const tile = await builder(flat)({ bodyId: 'ball', face: 'px', lod: 2, x: 1, y: 1 })
    const [a, b, c] = [[8, 8], [9, 8], [8, 9]].map(([column, row]) => tilePoint(tile.id, column, row))
    const middle = Math.hypot(...a.map((value, i) => (value + b[i] + c[i]) / 3)) * RADIUS - RADIUS
    expect(middle).toBeLessThan(-10)
    expect(tile.minHeight).toBeLessThanOrEqual(middle)
    expect(tile.maxHeight).toBe(0)
  })

  it('is plain data, the same whatever was built before it', async () => {
    const id = tileAt('moon', point(3), 12)
    const first = await build(id)
    const other = await builder(await openGround('moon', manifest, load))(id)
    expect(structuredClone(other)).toEqual(first)
    expect(first.materials).toEqual(new Uint8Array(TILE_STRIDE ** 2))
  })

  it('builds in reasonable time', async () => {
    const ids = Array.from({ length: 50 }, (_, n) => tileAt('moon', point(n + 500), FINEST))
    const parents = await Promise.all(ids.map((id) => build(tileParent(id)!)))
    const start = performance.now()
    ids.forEach((id, n) => buildTile(ground, id, parents[n]))
    const mean = (performance.now() - start) / ids.length
    console.log(`Mean time to build a finest tile: ${mean.toFixed(2)} ms`)
    expect(mean).toBeLessThan(15)
  })
})
