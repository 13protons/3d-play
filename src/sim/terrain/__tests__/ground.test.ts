/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import manifest from '../../../../public/data/bodies/moon/manifest.json'
import { CUBE_FACES, faceToDirection, tileAt, tileEdgeMeters } from '../cube'
import type { Vec3 } from '../cube'
import { openGround } from '../ground'
import type { Ground } from '../ground'
import type { LoadBytes } from '../mapLayers'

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

  it('changes by no more than detailBound when finer detail is added', () => {
    let changed = 0
    for (const coarse of [100_000, 4096, 512, 64, 8]) {
      for (let n = 0; n < 400; n++) {
        const change = Math.abs(ground.height(point(n), 4) - ground.height(point(n), coarse))
        expect(change).toBeLessThanOrEqual(ground.detailBound(coarse))
        changed = Math.max(changed, change)
      }
    }
    expect(changed).toBeGreaterThan(1)
    expect(ground.detailBound(4)).toBe(0)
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

  it('leaves most ground landable', () => {
    let landable = 0
    for (let n = 0; n < 2000; n++) {
      const a = point(n)
      const rise = (east: number, north: number) =>
        (ground.height(offset(a, east, north), 1) - ground.height(offset(a, -east, -north), 1)) / 4
      if (Math.atan(Math.hypot(rise(2, 0), rise(0, 2))) < Math.PI / 12) landable++
    }
    expect(landable / 2000).toBeGreaterThanOrEqual(0.6)
  })

  it('falls back to craters and reports when the base map is missing', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const bare = await open(() => Promise.reject(new Error('missing')))
    expect(report).toHaveBeenCalled()
    report.mockRestore()
    expect(bare.version).not.toBe(ground.version)
    const heights = Array.from({ length: 200 }, (_, n) => bare.height(point(n), 4))
    expect(heights.some((h) => h !== 0)).toBe(true)
    expect(Math.max(...heights.map(Math.abs))).toBeLessThanOrEqual(bare.highest)
    const { min, max } = bare.range(tileAt('moon', point(1), 10))
    expect([min, max]).toEqual([bare.lowest, bare.highest])
  })

  it('is flat for a body with no terrain', async () => {
    const flat = await openGround('earth', { physics: { radius: 6_371_000 } }, load)
    expect(flat.height([1, 2, 3], 1)).toBe(0)
    expect([flat.lowest, flat.highest, flat.detailBound(100_000)]).toEqual([0, 0, 0])
    expect(flat.range(tileAt('earth', [1, 2, 3], 5))).toEqual({ min: 0, max: 0 })
  })
})
