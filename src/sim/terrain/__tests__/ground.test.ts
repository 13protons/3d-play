/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import manifest from '../../../../public/data/bodies/moon/manifest.json'
import { CUBE_FACES, faceToDirection, tileAt, tileEdgeMeters } from '../cube'
import type { Vec3 } from '../cube'
import { CRATER_DEPTH, CRATER_RIM, CRATER_ROUNDING, craterGrid, craterHeight, craterRange } from '../craters'
import { openGround } from '../ground'
import type { Ground } from '../ground'
import type { LoadBytes } from '../mapLayers'
import { ROUGHNESS, ROUGHNESS_SLOPE, roughnessOf } from '../roughness'

const load: LoadBytes = async (path) => new Uint8Array(await readFile(`public${path}`)).buffer
const RADIUS = manifest.physics.radius

/** Deterministic noise, so failures repeat. */
const noise = (n: number) => {
  const value = Math.sin(n * 12.9898) * 43758.5453
  return value - Math.floor(value)
}
const point = (n: number): Vec3 => faceToDirection(CUBE_FACES[n % 6], noise(n) * 2 - 1, noise(n + 0.5) * 2 - 1)

/** A direction the given metres east and north of another, away from the poles. */
function offset([x, y, z]: Vec3, east: number, north: number): Vec3 {
  const flat = Math.hypot(x, z)
  const e = [z / flat, 0, -x / flat]
  const n = [-x * y / flat, flat, -z * y / flat]
  return [0, 1, 2].map((i) => [x, y, z][i] + (e[i] * east + n[i] * north) / RADIUS) as Vec3
}

const onSphere = (direction: Vec3) => direction.map((value) => value * RADIUS / Math.hypot(...direction)) as Vec3

const open = async (from: LoadBytes = load) => {
  const ground = await openGround('moon', manifest, from)
  await Promise.all(CUBE_FACES.map((face) => ground.prepare({ bodyId: 'moon', face, lod: 0, x: 0, y: 0 }, 1)))
  return ground
}

describe('ground', () => {
  let ground: Ground
  beforeAll(async () => { ground = await open() })

  it('gives the same height every time, whatever was asked before', async () => {
    const other = await open()
    const first = Array.from({ length: 200 }, (_, n) => ground.height(point(n), 1))
    for (let n = 199; n >= 0; n--) {
      other.height(point(n), 500)
      expect(other.height(point(n), 1)).toBe(first[n])
    }
    expect(other.version).toBe(ground.version)
  })

  it('has no steps', () => {
    for (let n = 0; n < 2000; n++) {
      const a = point(n)
      expect(Math.abs(ground.height(offset(a, 0.001, 0), 1) - ground.height(a, 1))).toBeLessThan(0.005)
    }
  })

  it('has no steps at the walls of any crater size\u2019s cubes', () => {
    for (let size = 8; size <= 8192; size *= 2) {
      const grid = craterGrid(RADIUS, size, 1)
      const { turn, shift, side } = grid
      // turn is a rotation, so its transpose brings a grid direction back.
      const back = (u: number[]) => [0, 1, 2].map((i) => turn[i] * u[0] + turn[i + 3] * u[1] + turn[i + 6] * u[2]) as Vec3
      for (let n = 0; n < 200; n++) {
        const [x, y, z] = point(n)
        const u = [0, 1, 2].map((i) => turn[3 * i] * x + turn[3 * i + 1] * y + turn[3 * i + 2] * z)
        const axis = n % 3
        const wall = (Math.round((u[axis] * RADIUS + shift) / side) * side - shift) / RADIUS
        if (Math.abs(wall) > 0.99) continue
        // Half a millimetre either side of the wall, staying on the sphere.
        const [a, b] = [-1, 1].map((end) => {
          const along = wall + end * 0.0005 * Math.sqrt(1 - wall * wall) / RADIUS
          const rest = Math.sqrt((1 - along * along) / (1 - u[axis] * u[axis]))
          return back(u.map((value, i) => i === axis ? along : value * rest))
        })
        for (const end of [a, b]) {
          const at = end.map((value) => value * RADIUS) as Vec3
          expect(Math.abs(craterHeight(at, RADIUS, grid, 0))).toBeLessThan(0.001)
        }
        expect(Math.abs(ground.height(a, 1) - ground.height(b, 1))).toBeLessThan(0.005)
      }
    }
  })

  // All sizes once shared one grid through the body's centre, which left whole planes and the
  // axis points bare. Each patch holds hundreds of cubes, so chance moves the covered share by
  // about a tenth of itself; a quarter is well outside that and far inside bare or doubled.
  it('craters old grid planes and axis points as much as anywhere else', () => {
    const share = (size: number, at: (n: number) => Vec3) => {
      const grid = craterGrid(RADIUS, size, 1)
      let covered = 0
      for (let n = 0; n < 6000; n++) if (craterHeight(at(n), RADIUS, grid, 0) !== 0) covered++
      return covered / 6000
    }
    for (let size = 8; size <= 8192; size *= 2) {
      const usual = share(size, (n) => onSphere(point(n)))
      const near = (value: number) => expect(Math.abs(value / usual - 1)).toBeLessThan(0.25)
      // A point with one coordinate exactly on a multiple of 12,288 m.
      near(share(size, (n) => {
        const plane = Math.round((noise(n + 0.25) * 2 - 1) * 140) * 12_288
        const angle = noise(n + 0.75) * 2 * Math.PI
        const ring = Math.sqrt(RADIUS * RADIUS - plane * plane)
        const at = [ring * Math.cos(angle), ring * Math.sin(angle)]
        at.splice(n % 3, 0, plane)
        return at as Vec3
      }))
      for (let axis = 0; axis < 6; axis++) {
        near(share(size, (n) => {
          const at = [(noise(n) - 0.5) * 40 * size, (noise(n + 0.5) - 0.5) * 40 * size]
          at.splice(axis % 3, 0, axis < 3 ? RADIUS : -RADIUS)
          return onSphere(at as Vec3)
        }))
      }
    }
  })

  it('bounds each crater size within reach of a point, across cube walls too', () => {
    // From a little at a rim to well past a whole crater.
    for (const share of [0.02, 0.1, 0.3]) {
      for (let size = 8; size <= 8192; size *= 32) {
        const reach = share * size
        const grid = craterGrid(RADIUS, size, 1)
        let beyond = 0
        for (let n = 0; n < 4000; n++) {
          const a = point(n)
          // From a sharp rim to one rounded as far as it goes.
          const blur = 0.3 * noise(n + 0.2) * size
          const [low, high] = craterRange(onSphere(a), RADIUS, grid, reach, blur)
          expect(low).toBeGreaterThanOrEqual(-CRATER_DEPTH * size)
          expect(high).toBeLessThanOrEqual(CRATER_RIM * size)
          const own = craterHeight(onSphere(a), RADIUS, grid, blur)
          for (let k = 0; k < 16; k++) {
            const away = 0.999 * reach * (k < 8 ? 1 : 0.5)
            const height = craterHeight(onSphere(offset(a, away * Math.cos(k * Math.PI / 4), away * Math.sin(k * Math.PI / 4))), RADIUS, grid, blur * noise(k))
            if (height < low || height > high) expect.fail(`${height} is outside ${low} to ${high}, size ${size}, point ${n}`)
            if (own === 0 && height !== 0) beyond++
          }
        }
        expect(beyond).toBeGreaterThan(20)
      }
    }
  })

  it('rounds a rim over the blur, and only ever lowers it', () => {
    const size = 512
    const grid = craterGrid(RADIUS, size, 1)
    /** The sharpest bend in a walk past a crater, as the change of slope over 4 m, and its lowest and highest points. */
    const walk = (start: Vec3, blur: number) => {
      const heights = Array.from({ length: 200 }, (_, i) => craterHeight(onSphere(offset(start, i * 2, 0)), RADIUS, grid, blur))
      const bends = heights.slice(4).map((height, i) => Math.abs(height - 2 * heights[i + 2] + heights[i]) / 4)
      return { bend: Math.max(...bends), heights }
    }
    let rims = 0
    for (let n = 0; n < 600; n++) {
      const sharp = walk(point(n), 0)
      if (sharp.bend < 0.1) continue
      rims++
      const [fine, coarse] = [walk(point(n), 8), walk(point(n), 24)]
      expect(fine.bend).toBeLessThan(0.55 * sharp.bend)
      expect(coarse.bend).toBeLessThan(0.6 * fine.bend)
      sharp.heights.forEach((height, i) => {
        expect(coarse.heights[i]).toBeLessThanOrEqual(fine.heights[i])
        expect(fine.heights[i]).toBeLessThanOrEqual(height)
        // And by no more than detailBound allows for.
        expect(height - coarse.heights[i]).toBeLessThanOrEqual(CRATER_ROUNDING * 24)
      })
    }
    expect(rims).toBeGreaterThan(20)
  })

  it('bounds the height and slope of each size of roughness, which is nowhere flat', () => {
    for (const side of [7.5, 120, 960]) {
      const height = roughnessOf(craterGrid(RADIUS, side / 1.5, 1))
      let steepest = 0
      let total = 0
      for (let n = 0; n < 20_000; n++) {
        // A quarter of them around the ends of the axes, where a sphere runs level with a grid.
        const a = n % 4 ? point(n) : offset([0, 0, n % 8 ? 1 : -1], (noise(n) - 0.5) * 40 * side, (noise(n + 0.5) - 0.5) * 40 * side)
        const angle = noise(n + 0.3) * 2 * Math.PI
        // From next to nothing, which also shows a step at a cube's wall, to half a cube.
        const away = side * (n % 2 ? 1e-4 : 0.5 * noise(n + 0.7))
        const [from, to] = [onSphere(a), onSphere(offset(a, away * Math.cos(angle), away * Math.sin(angle)))]
        const change = Math.abs(height(from) - height(to))
        const slope = change / Math.hypot(...from.map((value, i) => value - to[i]))
        expect(Math.abs(height(from))).toBeLessThanOrEqual(ROUGHNESS * side)
        expect(slope).toBeLessThanOrEqual(ROUGHNESS_SLOPE)
        steepest = Math.max(steepest, slope)
        total += slope
      }
      // The bound is one the ground comes near, and the mean is that of ground without bare parts.
      expect(steepest).toBeGreaterThan(0.6 * ROUGHNESS_SLOPE)
      expect(total / 20_000).toBeGreaterThan(0.1 * ROUGHNESS_SLOPE)
    }
  })

  it('leaves out roughness too fine for the detail asked for', () => {
    const mean = (feature: number, finer: number) => {
      let sum = 0
      for (let n = 0; n < 500; n++) sum += Math.abs(ground.height(point(n), feature) - ground.height(point(n), finer))
      return sum / 500
    }
    // 7.5 m is the smallest size, and craters stop at 8.
    expect(mean(3.8, 3.7)).toBeGreaterThan(0.02)
    expect(mean(3.7, 3.6)).toBeLessThan(0.01)
  })

  it('changes by no more than detailBound when finer detail is added', () => {
    let changed = 0
    for (const coarse of [100_000, 4096, 512, 64, 8, 3]) {
      for (let n = 0; n < 400; n++) {
        const change = Math.abs(ground.height(point(n), 0.5) - ground.height(point(n), coarse))
        expect(change).toBeLessThanOrEqual(ground.detailBound(coarse))
        changed = Math.max(changed, change)
      }
    }
    expect(changed).toBeGreaterThan(1)
    // Nothing is left out then, but rims still sharpen.
    expect(ground.detailBound(3)).toBeGreaterThan(0)
    expect(ground.detailBound(0.001)).toBeLessThan(0.01)
    expect(ground.detailBound(100_000)).toBeGreaterThan(ground.detailBound(4096))
  })

  it('stays inside range() for a tile at its finest', async () => {
    for (let n = 0; n < 40; n++) {
      const lod = n % 17
      const id = tileAt('moon', point(n), lod)
      const finest = tileEdgeMeters(RADIUS, lod) / 16
      await ground.prepare(id, finest)
      const { min, max } = ground.range(id)
      for (let k = 0; k < 100; k++) {
        const size = 2 / 2 ** lod
        const direction = faceToDirection(id.face, (id.x + noise(n * 100 + k)) * size - 1, (id.y + noise(n * 100 + k + 7777)) * size - 1)
        for (const feature of [finest, 1]) {
          const height = ground.height(direction, feature)
          expect(height).toBeGreaterThanOrEqual(Math.max(min, ground.lowest))
          expect(height).toBeLessThanOrEqual(Math.min(max, ground.highest))
        }
      }
    }
  })

  it('stays inside range() where there is nothing but roughness', async () => {
    const flat = new TextEncoder().encode(JSON.stringify({ version: 'flat', radius: RADIUS, lowest: 0, highest: 0, layers: [{ samplesPerFace: 8, chunks: [] }] }))
    const terrain = { ...manifest.terrain, craters: { largest: 1, smallest: 8 } }
    const rough = await openGround('moon', { ...manifest, terrain }, async () => flat.buffer)
    for (let n = 0; n < 200; n++) {
      const id = tileAt('moon', point(n), 10 + (n % 7))
      const { min, max } = rough.range(id)
      // Small steps on from the best of some random points, onto the very top and bottom of the tile.
      for (const side of [1, -1]) {
        const at = (x: number, y: number) =>
          side * rough.height(faceToDirection(id.face, (id.x + x) / 2 ** id.lod * 2 - 1, (id.y + y) / 2 ** id.lod * 2 - 1), 1)
        let best = { x: 0, y: 0, height: -Infinity }
        for (let k = 0; k < 300; k++) {
          const [x, y] = [best.x, best.y].map((value, i) => {
            const random = noise(n * 300 + k + i / 3)
            return k < 100 ? random : Math.min(1, Math.max(0, value + 0.2 * 0.97 ** (k - 100) * (2 * random - 1)))
          })
          const height = at(x, y)
          if (height > best.height) best = { x, y, height }
        }
        expect(best.height).toBeLessThanOrEqual(side > 0 ? max : -min)
        if (id.lod === 16) expect((side > 0 ? max : -min) - best.height).toBeLessThan(1)
      }
    }
  })

  it('sharpens rims as finer detail is asked for', () => {
    // Every size is drawn at both, so only the rims differ.
    let sharper = 0
    for (let n = 0; n < 2000; n++) {
      const change = ground.height(point(n), 1) - ground.height(point(n), 2.6)
      expect(change).toBeGreaterThan(-1e-9)
      if (change > 0.01) sharper++
    }
    expect(sharper).toBeGreaterThan(20)
  })

  it('leaves most ground landable', () => {
    let landable = 0
    for (let n = 0; n < 4000; n++) {
      const a = point(n)
      const rise = (east: number, north: number) =>
        (ground.height(offset(a, east, north), 1) - ground.height(offset(a, -east, -north), 1)) / 4
      if (Math.atan(Math.hypot(rise(2, 0), rise(0, 2))) < Math.PI / 12) landable++
    }
    expect(landable / 4000).toBeGreaterThanOrEqual(0.85)
  })

  describe('when the maps cannot be read', () => {
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

    it('tries again before giving up on them', async () => {
      const report = vi.spyOn(console, 'error')
      let failed = false
      const opening = openGround('moon', manifest, async (path) => {
        if (failed) return load(path)
        failed = true
        throw new Error('down')
      })
      await vi.advanceTimersByTimeAsync(1000)
      expect((await opening).version).toBe(ground.version)
      expect(report).not.toHaveBeenCalled()
    })

    it('falls back to craters and reports after three retries', async () => {
      const report = vi.spyOn(console, 'error').mockImplementation(() => {})
      const missing = vi.fn<LoadBytes>(() => Promise.reject(new Error('missing')))
      const opening = openGround('moon', manifest, missing)
      await vi.advanceTimersByTimeAsync(6999)
      expect(missing).toHaveBeenCalledTimes(3)
      expect(report).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(missing).toHaveBeenCalledTimes(4)
      expect(report).toHaveBeenCalled()

      const bare = await opening
      expect(bare.version).not.toBe(ground.version)
      const heights = Array.from({ length: 200 }, (_, n) => bare.height(point(n), 4))
      expect(heights.some((h) => h !== 0)).toBe(true)
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(bare.lowest)
      expect(Math.max(...heights)).toBeLessThanOrEqual(bare.highest)
      // Craters dig four times as deep as their rims rise; roughness, in cubes of 960 m down to 7.5, does as much of both.
      const rough = ROUGHNESS * (1920 - 7.5)
      expect(bare.highest - rough).toBeCloseTo((-bare.lowest - rough) / 4)
      // A tile too coarse to draw any crater allows for them all; a finer one looks at its own.
      expect(bare.range(tileAt('moon', point(1), 2))).toEqual({ min: bare.lowest, max: bare.highest })
      const { min, max } = bare.range(tileAt('moon', point(1), 10))
      expect(min).toBeGreaterThanOrEqual(bare.lowest)
      expect(max).toBeLessThanOrEqual(bare.highest)
    })
  })

  it('is flat for a body with no terrain', async () => {
    const flat = await openGround('earth', { physics: { radius: 6_371_000 } }, load)
    expect(flat.height([1, 2, 3], 1)).toBe(0)
    expect([flat.lowest, flat.highest, flat.detailBound(100_000)]).toEqual([0, 0, 0])
    expect(flat.range(tileAt('earth', [1, 2, 3], 5))).toEqual({ min: 0, max: 0 })
  })
})
