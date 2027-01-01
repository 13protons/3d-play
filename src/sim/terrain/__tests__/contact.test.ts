/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import manifest from '../../../../public/data/bodies/moon/manifest.json'
import { TILE_INDEX, tileMeshData } from '../../../render/terrain/tileMesh'
import { fromBodyFixed, toBodyFixed } from '../bodyFrame'
import { HeldGround } from '../contact'
import { CUBE_FACES, faceToDirection, tileAt, tileKey, tileParent } from '../cube'
import type { TileId, Vec3 } from '../cube'
import { openGround } from '../ground'
import type { Ground } from '../ground'
import type { TerrainTile } from '../messages'
import { FINEST_LEVEL } from '../select'
import { buildTile, pointSpacing, TILE_SEGMENTS, tilePoint } from '../tile'

// Building real tiles is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

const RADIUS = manifest.physics.radius
const CORNER = faceToDirection('px', 1, 1)

/** Deterministic noise, so failures repeat. */
const noise = (n: number) => {
  const value = Math.sin(n * 12.9898) * 43758.5453
  return value - Math.floor(value)
}
const anywhere = (n: number): Vec3 => faceToDirection(CUBE_FACES[n % 6], noise(n) * 2 - 1, noise(n + 0.5) * 2 - 1)

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const plus = (a: Vec3, b: Vec3, scale = 1) => a.map((value, k) => value + b[k] * scale) as Vec3
const unit = (a: Vec3) => a.map((value) => value / Math.hypot(...a)) as Vec3
const between = (from: Vec3, to: Vec3, t: number) => plus(from, plus(to, from, -1), t)
const at = (direction: Vec3, height: number) => unit(direction).map((value) => value * (RADIUS + height)) as Vec3
const altitude = (point: Vec3) => Math.hypot(...point) - RADIUS
/** The direction `metres` along the ground from another, towards `heading`. */
const beside = (direction: Vec3, heading: Vec3, metres: number) => {
  const up = unit(direction)
  return unit(plus(up, unit(plus(heading, up, -dot(heading, up))), metres / RADIUS))
}
const HEADINGS: Vec3[] = [[1, 0.3, 0.2], [-0.2, 1, 0.4], [0.3, -0.2, 1], [-1, -0.5, 0.1], [0.2, -1, -0.6], [0.1, 0.4, -1]]

/** Ground of any shape, with loose bounds. */
const shaped = (lowest: number, highest: number, height: (direction: Vec3) => number): Ground => ({
  bodyId: 'moon', version: 'shaped', radius: RADIUS, lowest, highest, height,
  prepare: async () => {}, missing: () => [], fetch: async () => {},
  models: [], detailBound: () => 0, largestOmitted: () => 0, range: () => ({ min: lowest, max: highest }),
})

/** Builds tiles the way the server will: chunks first, parents before children. */
function world(ground: Ground) {
  const built = new Map<string, TerrainTile>()
  const build = async (id: TileId): Promise<TerrainTile> => {
    const key = tileKey(id, ground.version)
    let tile = built.get(key)
    if (!tile) {
      const above = tileParent(id)
      const parent = above && await build(above)
      await ground.prepare(id, 2 * pointSpacing(RADIUS, id.lod))
      tile = buildTile(ground, id, parent)
      built.set(key, tile)
    }
    return tile
  }
  return {
    build,
    empty: () => new HeldGround('moon', RADIUS, ground.lowest, ground.highest),
    /** Holds the finest tiles under a path, and every tile beside those. */
    async under(held: HeldGround, from: Vec3, to = from) {
      const steps = Math.ceil(Math.hypot(...plus(to, from, -1)) / 20) + 1
      for (let i = 0; i <= steps; i++) {
        const id = tileAt('moon', between(from, to, i / steps), FINEST_LEVEL)
        for (let n = 0; n < 9; n++) {
          held.add(await build(tileAt('moon', tilePoint(id, 16 + 17 * (n % 3 - 1), 16 + 17 * (Math.floor(n / 3) - 1)), FINEST_LEVEL)))
        }
      }
      return held
    },
  }
}

describe('contact with the ground', () => {
  let moon: ReturnType<typeof world>
  beforeAll(async () => {
    moon = world(await openGround('moon', manifest, async (path) => new Uint8Array(await readFile(`public${path}`)).buffer))
  })

  /** A point on one of the drawn triangles; some fall on their edges and corners. */
  const drawnPoint = ({ origin, attributes: { position } }: ReturnType<typeof tileMeshData>, n: number): Vec3 => {
    const triangle = Math.floor(noise(n) * TILE_SEGMENTS ** 2 * 2) * 3
    const share = [noise(n + 0.2), noise(n + 0.4), noise(n + 0.6)].map((value, k) => n % 4 === 1 && !k || n % 4 === 2 && k ? 0 : value)
    const total = share[0] + share[1] + share[2]
    return [0, 1, 2].map((axis) => origin[axis] + share.reduce((sum, value, k) =>
      sum + value / total * position[TILE_INDEX[triangle + k] * 3 + axis], 0)) as Vec3
  }

  it('returns the height of the drawn triangle, with the body turned', async () => {
    const spin = { rotationPhase: 0.5238, angularVelocity: 2.662e-6, axialTilt: 178.46 }
    const places = [CORNER, faceToDirection('nz', -1, -1), faceToDirection('py', 1, 0.3), [0, 1, 0] as Vec3, anywhere(1)]
    let worst = 0
    for (const place of places) {
      const held = await moon.under(moon.empty(), place)
      const { id } = await moon.build(tileAt('moon', place, FINEST_LEVEL))
      // The tile and those around it, over the cube's edges too.
      for (const [column, row] of [[16, 16], [-1, 16], [33, 16], [16, -1], [16, 33]]) {
        const mesh = tileMeshData(await moon.build(tileAt('moon', tilePoint(id, column, row), FINEST_LEVEL)), RADIUS)
        for (let n = 0; n < 400; n++) {
          // The far edges of the others may belong to tiles that are not held.
          const point = drawnPoint(mesh, column === 16 && row === 16 ? n : 4 * n)
          const turned = toBodyFixed(fromBodyFixed(point, spin, 1e6), spin, 1e6)
          worst = Math.max(worst, Math.abs(held.height(turned)! - altitude(point)))
        }
      }
    }
    expect(worst).toBeLessThan(0.001)
  })

  it('reads coarser drawn triangles to 1 cm too, down to the levels that sag by that much', async () => {
    for (let n = 0; n < 14; n++) {
      const held = moon.empty()
      const tile = await moon.build(tileAt('moon', anywhere(n), 9 + n % 7))
      held.add(tile)
      const mesh = tileMeshData(tile, RADIUS)
      for (let k = 0; k < 200; k++) {
        // Off the edges, which may belong to a tile that is not held.
        const point = drawnPoint(mesh, 4 * k)
        expect(Math.abs(held.height(point)! - altitude(point))).toBeLessThan(0.01)
      }
    }
  })

  it('answers from the finest tile it holds, and not at all without one', async () => {
    const place = anywhere(5)
    const held = moon.empty()
    expect(held.height(place)).toBeNull()
    expect(held.normal(place)).toBeNull()
    held.add(await moon.build(tileAt('moon', place, 6)))
    const coarse = held.height(place)
    await moon.under(held, place)
    const fine = held.height(place)
    expect(fine).not.toBe(coarse)
    held.add(await moon.build(tileAt('moon', place, 9)))
    expect(held.height(place)).toBe(fine)
  })

  it('forgets far tiles', async () => {
    const [here, there] = [anywhere(5), anywhere(6)]
    const held = await moon.under(await moon.under(moon.empty(), here), there)
    held.keepWithin(at(here, held.height(here)! + 500), 1000)
    expect(held.height(here)).not.toBeNull()
    expect(held.height(there)).toBeNull()
    held.keepWithin(at(here, held.height(here)! + 500), 100)
    expect(held.height(here)).toBeNull()
  })

  it.each([0, 10, 15, 35])('measures a slope of %i°, over tile and cube edges too', async (degrees) => {
    for (const place of [CORNER, faceToDirection('ny', 0.2, -1), ...[1, 2, 3].map(anywhere)]) {
      const up = unit(place)
      const along = unit(plus([0.3, 1, -0.2], up, -dot([0.3, 1, -0.2], up)))
      const slope = Math.tan(degrees * Math.PI / 180)
      const hill = world(shaped(-1e6, 1e6, (direction) => slope * RADIUS * dot(unit(direction), along)))
      const held = await hill.under(hill.empty(), place)
      for (let n = 0; n < 6; n++) {
        const spot = beside(place, HEADINGS[n], n)
        const normal = held.normal(spot.map((value) => value * 7) as Vec3)!
        expect(Math.hypot(...normal)).toBeCloseTo(1, 12)
        expect(Math.acos(Math.min(1, dot(normal, unit(spot)))) * 180 / Math.PI).toBeCloseTo(degrees, 1)
        if (degrees) expect(dot(normal, along)).toBeLessThan(0)
      }
    }
  })

  it.each([1, 50, 2500, 12_000])('finds the ground at %i m/s straight down', async (speed) => {
    for (const place of [CORNER, anywhere(1), anywhere(8)]) {
      const held = await moon.under(moon.empty(), place)
      const ground = held.height(place)!
      const clearance = 3.2
      const fall = speed * 0.1
      let height = ground + clearance + 2.37 * fall
      let steps = 0
      for (; steps < 5; steps++, height -= fall) {
        const [from, to] = [at(place, height), at(place, height - fall)]
        expect(held.ready(from, to, clearance)).not.toBe('missing')
        const hit = held.sweep(from, to, clearance)
        if (!hit) continue
        expect(hit.t).toBeCloseTo(0.37, 2)
        expect(Math.abs(altitude(between(from, to, hit.t)) - ground - clearance)).toBeLessThan(0.001)
        expect(Math.hypot(...plus(hit.point, at(place, ground), -1))).toBeLessThan(0.001)
        expect(Math.hypot(...plus(hit.normal, held.normal(place)!, -1))).toBeLessThan(1e-6)
        break
      }
      expect(steps).toBe(2)
    }
  })

  it('hits a ridge it would clear at both ends of the step', async () => {
    for (const place of [CORNER, anywhere(2)]) {
      const heading = HEADINGS[0]
      const along = unit(plus(beside(place, heading, 1e5), unit(place), -1))
      const across = (direction: Vec3) => RADIUS * dot(plus(unit(direction), unit(place), -1), along)
      const ridge = world(shaped(-100, 100, (direction) => 60 * Math.exp(-((across(direction) / 12) ** 2))))
      const from = at(beside(place, heading, -110), 30)
      const to = at(beside(place, heading, 140), 30)
      const held = await ridge.under(ridge.empty(), from, to)
      expect(held.ready(from, to, 2)).toBe('held')
      const hit = held.sweep(from, to, 2)!
      expect(altitude(hit.point)).toBeCloseTo(28, 1)
      expect(across(hit.point)).toBeLessThan(0)
      // The near side of the ridge leans back at the craft.
      expect(dot(hit.normal, along)).toBeLessThan(-0.5)
      const over = [from, to].map((point) => at(point, 70))
      expect(held.sweep(over[0], over[1], 2)).toBeNull()
    }
  })

  it('says missing when low over ground it only holds coarsely, clear when above its ceiling', async () => {
    const place = anywhere(4)
    const held = moon.empty()
    const above = (height: number): [Vec3, Vec3] => [at(place, height), at(beside(place, HEADINGS[1], 60), height)]
    const { highest } = await openGround('moon', manifest, async (path) => new Uint8Array(await readFile(`public${path}`)).buffer)
    expect(held.ready(...above(highest + 20), 5)).toBe('clear')
    expect(held.ready(...above(highest - 100), 5)).toBe('missing')
    const coarse = await moon.build(tileAt('moon', place, 11))
    held.add(coarse)
    expect(coarse.maxHeight + 20).toBeLessThan(highest - 100)
    expect(held.ready(...above(coarse.maxHeight + 20), 5)).toBe('clear')
    expect(held.ready(...above(coarse.maxHeight - 1), 5)).toBe('missing')
    expect(held.ready(...above(coarse.maxHeight + 20), 40)).toBe('missing')
    // Only the last part of the path is low.
    const [from] = above(coarse.maxHeight + 500)
    const [, to] = above(coarse.minHeight)
    expect(held.ready(from, to, 5)).toBe('missing')
    await moon.under(held, ...above(coarse.minHeight))
    expect(held.ready(from, to, 5)).toBe('held')
    expect(held.ready(...above(coarse.maxHeight + 20), 5)).toBe('clear')
  })

  it('waits for each tile a path crosses low, and for those its slopes are read from', async () => {
    for (const place of [CORNER, anywhere(4)]) {
      const id = tileAt('moon', place, FINEST_LEVEL)
      const middle = tilePoint(id, 16, 16)
      const neighbour = tilePoint(id, 33, 16)
      const nearly = tilePoint(id, 31, 16)
      const floor = (await moon.build(id)).minHeight
      const held = moon.empty()
      for (const [column, row] of [[16, 16], [-1, 16], [16, -1], [16, 33]]) {
        held.add(await moon.build(tileAt('moon', tilePoint(id, column, row), FINEST_LEVEL)))
      }
      expect(held.ready(at(middle, floor), at(middle, floor), 5)).toBe('held')
      expect(held.ready(at(middle, floor), at(nearly, floor), 5)).toBe('missing')
      expect(held.ready(at(middle, floor), at(neighbour, floor), 5)).toBe('missing')
      held.add(await moon.build(tileAt('moon', neighbour, FINEST_LEVEL)))
      expect(held.ready(at(middle, floor), at(nearly, floor), 5)).toBe('held')
      expect(held.ready(at(middle, floor), at(neighbour, floor), 5)).toBe('held')
      // Four tiles meet at this corner, one of them not held; at the cube's own corner only three.
      const corner = tilePoint(id, 32, 32)
      expect(held.ready(at(middle, floor), at(beside(corner, middle, 1), floor), 5)).toBe(place === CORNER ? 'held' : 'missing')
    }
  })

  it('waits for the ground beside the path that a craft of this height stands on when it is on a slope', async () => {
    const place = anywhere(4)
    const id = tileAt('moon', place, FINEST_LEVEL)
    const held = moon.empty()
    held.add(await moon.build(id))
    const edge = tilePoint(id, 32, 16)
    const { minHeight } = await moon.build(id)
    const near = (metres: number) => at(beside(edge, tilePoint(id, 16, 16), metres), minHeight)
    // 2 m for the slope, and 0.26 of the clearance.
    expect(held.ready(near(3), near(3), 1)).toBe('held')
    expect(held.ready(near(3), near(3), 5)).toBe('missing')
    expect(held.ready(near(4), near(4), 5)).toBe('held')
    expect(held.ready(near(4), near(4), 10)).toBe('missing')
  })

  it('judges paths over tiles of mixed levels as very fine steps do', async () => {
    const answers = { clear: 0, held: 0, missing: 0 }
    for (let n = 0; n < 80; n++) {
      const place = n % 4 ? anywhere(n % 3) : CORNER
      const held = moon.empty()
      const lods = new Map<string, TerrainTile>()
      const heading = HEADINGS[n % 6]
      for (let k = 0; k < 14; k++) {
        const tile = await moon.build(tileAt('moon', beside(place, HEADINGS[k % 6], 90 * noise(n + k / 14)), n % 2 ? FINEST_LEVEL : 12 + k % 5))
        held.add(tile)
        lods.set(tileKey(tile.id, ''), tile)
      }
      const under = (direction: Vec3) => {
        let id: TileId | null = tileAt('moon', direction, FINEST_LEVEL)
        while (id && !lods.has(tileKey(id, ''))) id = tileParent(id)
        return id && lods.get(tileKey(id, ''))!
      }
      const [low] = lods.values()
      const height = (k: number) => low.maxHeight + 5 + 24 * (noise(n + k) - 0.6)
      const from = at(beside(place, heading, -60 * noise(n + 0.1)), height(0.3))
      const to = at(beside(place, heading, 60 * noise(n + 0.2)), height(0.4))
      const length = Math.hypot(...plus(to, from, -1))
      let [touches, unheld, near, spare] = [false, false, false, false]
      for (let along = 0; along < length; along += 0.2) {
        const point = between(from, to, along / length)
        const tile = under(point)
        if (tile && altitude(point) > tile.maxHeight + 5) continue
        touches = true
        if (tile?.id.lod !== FINEST_LEVEL) unheld = true
        const cell = tileAt('moon', point, FINEST_LEVEL)
        for (let k = 0; k < 9; k++) {
          const other = tilePoint(cell, 16 + 17 * (k % 3 - 1), 16 + 17 * (Math.floor(k / 3) - 1))
          if (under(other)?.id.lod !== FINEST_LEVEL) spare = true
        }
        for (let turn = 0; turn < 8; turn++) {
          const side = plus(HEADINGS[0], HEADINGS[1], Math.tan(turn * Math.PI / 8 + 0.1))
          for (const reach of [-2, 2]) if (under(beside(point, side, reach))?.id.lod !== FINEST_LEVEL) near = true
        }
      }
      const answer = held.ready(from, to, 5)
      answers[answer]++
      if (!touches) expect(answer).toBe('clear')
      else if (unheld || near) expect(answer).toBe('missing')
      // It may also wait for a tile beside those the path crosses, as it does not look exactly where.
      else if (!spare) expect(answer).toBe('held')
    }
    expect(Math.min(...Object.values(answers))).toBeGreaterThan(10)
  }, 30_000)

  it('walks an equatorial path in few steps, though rounding wobbles it across the tiles\u2019 edge', async () => {
    const spin = { rotationPhase: 0.5238, angularVelocity: 2.662e-6, axialTilt: 178.46 }
    const flat = world(shaped(-10, 20_000, () => 0))
    const held = flat.empty()
    // Coarse tiles on both sides of the equator, with ceilings the path is above.
    for (let k = 0; k < 40; k++) {
      for (const side of [-1e-6, 1e-6]) {
        const tile = await flat.build(tileAt('moon', [Math.cos(k / 100), side, Math.sin(k / 100)], 7))
        held.add({ ...tile, maxHeight: 10 })
      }
    }
    const lookups = vi.spyOn(Map.prototype, 'get')
    let most = 0
    for (let n = 0; n < 150; n++) {
      const angle = 0.05 + 0.3 * noise(n)
      const point = (ahead: number) => {
        const turned = angle + ahead / RADIUS
        const local = at([Math.cos(turned), 0, Math.sin(turned)], 5000)
        return toBodyFixed(fromBodyFixed(local, spin, n * 977), spin, n * 977)
      }
      const [from, to] = [point(0), point(2750)]
      lookups.mockClear()
      const answer = held.ready(from, to, 5)
      most = Math.max(most, lookups.mock.calls.length)
      if (answer !== 'clear') expect.fail(`path ${n} is ${answer}`)
    }
    lookups.mockRestore()
    expect(most).toBeLessThan(200)
  })

  it('waits for the tiles on both sides of an edge that a path runs along', async () => {
    const flat = world(shaped(-10, 10, () => 0))
    for (const drift of [-0.09, -1e-9, 0, 1e-9, 0.09]) {
      const path = (metres: number, side: number) => at([Math.cos(metres / RADIUS), side / RADIUS, Math.sin(metres / RADIUS)], 3)
      const [from, to] = [path(200, -drift / 2), path(500, drift / 2)]
      const both = await flat.under(flat.empty(), from, to)
      expect(both.ready(from, to, 5)).toBe('held')
      for (const side of [-1, 1]) {
        const one = flat.empty()
        for (let metres = 100; metres < 600; metres += 10) one.add(await flat.build(tileAt('moon', path(metres, side), FINEST_LEVEL)))
        expect(one.ready(from, to, 5)).toBe('missing')
      }
    }
  })

  it('waits when a path is not made of finite numbers', () => {
    const good = at(CORNER, 1e6)
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(moon.empty().ready([bad, 0, 0], good, 5)).toBe('missing')
      expect(moon.empty().ready(good, [0, 0, bad], 5)).toBe('missing')
      expect(moon.empty().ready([bad, 0, 0], [bad, 0, 0], 5)).toBe('missing')
    }
  })

  it('handles ground below the reference sphere', async () => {
    let n = 0
    const depth = async () => {
      const held = moon.empty()
      held.add(await moon.build(tileAt('moon', anywhere(n), 6)))
      return held.height(anywhere(n))!
    }
    while (await depth() > -1500) n++
    const place = anywhere(n)
    const held = await moon.under(moon.empty(), place)
    expect(held.height(place)).toBeLessThan(-1000)
    const [from, to] = [at(place, 5), at(place, held.height(place)! - 5)]
    expect(held.ready(from, to, 2)).toBe('held')
    const hit = held.sweep(from, to, 2)!
    expect(altitude(hit.point)).toBeCloseTo(held.height(place)!, 3)
    expect(held.sweep(from, at(place, held.height(place)! + 2.1), 2)).toBeNull()
  })

  it('answers at once for a path that starts too low, even one that rises or stands still', async () => {
    const place = anywhere(1)
    const held = await moon.under(moon.empty(), place)
    const ground = held.height(place)!
    for (const [start, end] of [[1.9, 50], [1.9, 1.9], [-300, 50], [-300, -400]]) {
      const [from, to] = [at(place, ground + start), at(place, ground + end)]
      expect(held.ready(from, to, 2)).toBe('held')
      const hit = held.sweep(from, to, 2)!
      expect(hit.t).toBe(0)
      expect(altitude(hit.point)).toBeCloseTo(ground, 3)
    }
    const still = at(place, ground + 2.1)
    expect(held.sweep(still, still, 2)).toBeNull()
  })

  it('finds the near side of the body on a path right through it', async () => {
    const place = anywhere(1)
    const held = await moon.under(moon.empty(), place)
    const [from, to] = [at(place, 20_000), at(place, 20_000).map((value) => -value) as Vec3]
    expect(held.ready(from, to, 2)).toBe('missing')
    const hit = held.sweep(from, to, 2)!
    expect(Math.hypot(...plus(hit.point, at(place, held.height(place)!), -1))).toBeLessThan(0.01)
    expect(moon.empty().ready(from, [0, 0, 0], 2)).toBe('missing')
    expect(held.ready([0, 0, 0], [0, 0, 0], 2)).toBe('missing')
  })

  it('finds the same first contact as very fine steps', async () => {
    let hits = 0
    let misses = 0
    // Crests a few metres apart, which a low path often only just clips.
    const waves = HEADINGS.slice(0, 3).map(unit)
    const rough = world(shaped(-3, 3, (direction) => waves.reduce((sum, wave) => sum + Math.sin(RADIUS * dot(unit(direction), wave)), 0)))
    for (let n = 0; n < 80; n++) {
      const place = n % 5 ? anywhere(n % 3) : CORNER
      const heading = HEADINGS[n % 6]
      const start = beside(place, heading, -120 * noise(n + 0.1))
      const end = beside(place, heading, 120 * noise(n + 0.2))
      const { under, empty } = n % 2 ? rough : moon
      const held = await under(empty(), at(start, 0), at(end, 0))
      const clearance = 5 * noise(n + 0.3)
      // Half of the paths over the crests run level, just under the tops.
      const level = n % 4 === 1 ? 3 - 0.4 * noise(n + 0.7) : null
      const from = at(start, clearance + (level ?? held.height(start)! + 0.5 + 15 * noise(n + 0.4)))
      const to = at(end, clearance + (level ?? held.height(end)! + 25 * (noise(n + 0.6) - 0.5)))
      const length = Math.hypot(...plus(to, from, -1))
      const touches = (t: number) => {
        const point = between(from, to, t)
        return altitude(point) - held.height(point)! <= clearance
      }
      expect(held.ready(from, to, clearance)).not.toBe('missing')
      const hit = held.sweep(from, to, clearance)
      if (hit) hits++
      else misses++
      const reached = hit ? hit.t * length : length
      // Before the contact there may only be corners too thin for the stated limit.
      let inside = 0
      for (let along = 0; along < reached - 0.001; along += 0.02) {
        inside = touches(along / length) ? inside + 0.02 : 0
        if (inside > 0.35) expect.fail(`path ${n} passes through the ground ${along} m along`)
      }
      if (hit) {
        expect(touches(hit.t)).toBe(true)
        if (hit.t) expect(touches(hit.t - 0.001 / length)).toBe(false)
      }
    }
    expect(Math.min(hits, misses)).toBeGreaterThan(10)
  }, 30_000)
})
