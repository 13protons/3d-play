/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it } from 'vitest'
import manifest from '../../../../public/data/bodies/earth/manifest.json'
import lakeMission from '../../../../public/data/scenarios/lake-shore.json'
import bankMission from '../../../../public/data/scenarios/river-bank.json'
import { toBodyFixed } from '../bodyFrame'
import { tileAt } from '../cube'
import type { Vec3 } from '../cube'
import { openGround } from '../ground'
import type { Ground } from '../ground'
import type { TerrainTile } from '../messages'
import { openRivers } from '../rivers'
import type { River } from '../rivers'
import { buildTile, pointSpacing, tilePoint, TILE_SEGMENTS, TILE_STRIDE } from '../tile'

const RADIUS = 6_371_000
const watersOfEarth = async () => await Promise.all([manifest.terrain.rivers, manifest.terrain.lakes].map(async (path) => new Int16Array(new Uint8Array(await readFile(`public${path}`)).buffer))) as [Int16Array<ArrayBuffer>, Int16Array<ArrayBuffer>]
/** Degrees of latitude and longitude to a direction. */
const at = (lat: number, lon: number): Vec3 => {
  const [a, o] = [lat, lon].map((degrees) => (degrees * Math.PI) / 180)
  return [Math.cos(a) * Math.cos(o), Math.sin(a), -Math.cos(a) * Math.sin(o)]
}

describe('a river and one that joins it', () => {
  // Along the equator from 10° to 11° east, falling from 60 to 40 m; the other comes down from the north to its middle.
  const point = (lat: number, lon: number, width: number, level: number) => [lat / 90 * 32767, lon / 180 * 32767, width, level * 2].map(Math.round)
  const range = (count: number) => Array.from({ length: count }, (_, i) => i)
  const main = range(15).flatMap((i) => point(0, 10 + i / 14, 600, 60 - 20 * i / 14))
  const side = range(8).flatMap((i) => point(0.5 - i / 14, 10.5, 200, 70 - 20 * i / 7))
  const rivers = openRivers('earth', RADIUS, 1969, Int16Array.from([2, 15, -1, -1, ...main, 8, 0, 7, ...side]))
  const carve = (lat: number, lon: number, land = 100) => rivers.carve(at(lat, lon), 1, land, () => land)
  /** Across the main river, every 30 m. */
  const across = (lon: number) => range(1000).map((i) => carve((i - 500) * 30 / 111_195, lon)).filter((river): river is River => river !== null)

  it('bends, and falls all the way', () => {
    const middles = range(20).map((i) => across(10.05 + i * 0.045).reduce((a, b) => b.aside < a.aside ? b : a))
    for (const { aside, bed, water } of middles) {
      expect(aside).toBeLessThan(-200)
      expect(bed).toBeLessThan(water - 5)
    }
    // Where two rivers are near, the level is between theirs, which are half a metre off at most.
    middles.slice(1).forEach(({ water }, i) => expect(water).toBeLessThan(middles[i].water + 0.5))
    // Off the line it was given somewhere.
    expect(range(20).some((i) => (carve(0, 10.05 + i * 0.045)?.aside ?? 1) > 0)).toBe(true)
  })

  it('has dry banks, and leaves the land beyond its valley alone', () => {
    for (const lon of [10.1, 10.3, 10.8]) {
      for (const { aside, bed, water } of across(lon)) if (aside > 0) expect(bed).toBeGreaterThan(water)
    }
    expect(carve(0.2, 10.1)).toBeNull()
    expect(carve(-0.4, 10.5)).toBeNull()
  })

  it('has no step in the ground, where the rivers meet or anywhere else', () => {
    for (const lon of [10.42, 10.47, 10.5, 10.53, 10.58]) {
      let last = 100
      for (let i = 0; i < 2400; i++) {
        const { bed } = carve(-0.1 + i * 10 / 111_195, lon) ?? { bed: 100 }
        // On 10 m of ground.
        expect(Math.abs(bed - last)).toBeLessThan(2)
        last = bed
      }
    }
  })

  it('raises no banks out of the sea, and keeps its water at sea level there', () => {
    for (const river of range(1000).map((i) => carve((i - 500) * 30 / 111_195, 10.2, -20))) {
      if (river) expect(river.bed).toBeCloseTo(-20, 6)
      if (river) expect(river.water).toBe(0)
    }
  })

  it('is left out where points are too far apart to show it', () => {
    expect(rivers.carve(at(0, 10.5), 2000, 100, () => 100)).toBeNull()
  })
})

describe('a lake, and one that a river runs through', () => {
  const place = (lat: number, lon: number) => [lat / 90 * 32767, lon / 180 * 32767].map(Math.round)
  const course = Array.from({ length: 15 }, (_, i) => [...place(0, 10 + i / 14), 300, 100]).flat()
  const waters = openRivers('earth', RADIUS, 1969, Int16Array.from([1, 15, -1, -1, ...course]), Int16Array.from([...place(0, 10.5), 400, 100, ...place(1, 10.5), 100, 400]))
  const carve = (lat: number, lon: number, feature = 1) => waters.carve(at(lat, lon), feature, 220, () => 220)

  it('is level, with a shore that wanders and dry banks', () => {
    const edges = Array.from({ length: 36 }, (_, i) => {
      const [north, east] = [Math.sin(i * Math.PI / 18), Math.cos(i * Math.PI / 18)]
      for (let far = 0; ; far += 10) {
        const { aside, bed, water } = carve(1 + north * far / 111_195, 10.5 + east * far / 111_195)!
        expect(water).toBeCloseTo(200, 6)
        if (aside < 0) expect(bed).toBeLessThan(water)
        else return expect(bed).toBeGreaterThanOrEqual(water), far
      }
    })
    expect(Math.min(...edges)).toBeGreaterThan(300)
    expect(Math.max(...edges)).toBeLessThan(2100)
    expect(Math.max(...edges) - Math.min(...edges)).toBeGreaterThan(200)
    expect(carve(1.04, 10.5)).toBeNull()
  })

  it('takes in the river at its own level, without a step in the ground', () => {
    let last = 220
    for (let i = 0; i < 3000; i++) {
      const found = carve(-0.13 + i * 10 / 111_195, 10.5)
      if (found) expect(found.water).toBeCloseTo(50, 6)
      if (!found || found.aside > 0) expect(Math.abs((found?.bed ?? 220) - last)).toBeLessThan(5)
      last = found?.bed ?? 220
    }
  })

  it('tells tiles of what is left out there, however large the rest is', () => {
    const { widths, lowest, highest } = waters.reaching(tileAt('earth', at(0, 10.5), 8))!
    expect(widths.filter(Boolean)).toEqual([300, 8000])
    expect(lowest).toBeLessThan(50)
    expect(highest).toBeGreaterThan(50)
    expect(carve(0, 10.5, 1000)).not.toBeNull()
    expect(carve(1, 10.5, 4000)).toBeNull()
  })
})

describe.each([['big river', bankMission], ['lake', lakeMission]])('the %s of the invented Earth', (_, mission) => {
  let ground: Ground
  let files: Awaited<ReturnType<typeof watersOfEarth>>
  const { radius, angularVelocity, axialTilt } = manifest.physics
  const { position } = mission.vehicles[0]
  const bank = toBodyFixed(position.local.map((value) => value / radius) as Vec3, { rotationPhase: mission.bodies.earth.rotationPhase, angularVelocity, axialTilt }, 0)
  beforeAll(async () => {
    files = await watersOfEarth()
    ground = await openGround('earth', manifest, async (path) => new Uint8Array(await readFile(`public${path}`)).buffer)
  })

  it('stays within the stated range of tiles of every size, with its shore in them', async () => {
    for (let lod = 5; lod <= 16; lod++) {
      const id = tileAt('earth', bank, lod)
      await ground.prepare(id, 2 * pointSpacing(RADIUS, lod))
      const { heights, beds, minHeight, maxHeight } = buildTile(ground, id, null)
      for (let row = 1; row <= TILE_SEGMENTS + 1; row++) {
        for (let column = 1; column <= TILE_SEGMENTS + 1; column++) {
          expect(heights[row * TILE_STRIDE + column]).toBeGreaterThanOrEqual(minHeight)
          expect(heights[row * TILE_STRIDE + column]).toBeLessThanOrEqual(maxHeight)
        }
      }
      if (lod < 10 || lod > 13) continue
      expect(Math.min(...beds!)).toBeLessThan(-3)
      expect(Math.max(...beds!)).toBeGreaterThan(3)
    }
  })

  it('counts as an error on tiles too coarse to show it, and so does a shore between points', async () => {
    const { widths } = openRivers('earth', radius, manifest.terrain.seed, ...files).reaching(tileAt('earth', bank, 8))!
    const widest = Math.max(...widths.filter(Boolean))
    let parent: TerrainTile | null = null
    for (let lod = 0; lod <= 16; lod++) {
      const id = tileAt('earth', bank, lod)
      const spacing = pointSpacing(RADIUS, lod)
      await ground.prepare(id, 2 * spacing)
      const tile: TerrainTile = buildTile(ground, id, parent)
      const { beds, heightError } = tile
      const most = parent?.heightError ?? Infinity
      parent = tile
      if (lod < 3) continue
      if (widest < 1.5 * spacing) expect(heightError).toBeGreaterThanOrEqual(Math.min(most, widest))
      if (Math.min(...beds!) <= 0 && Math.max(...beds!) > 0) expect(heightError).toBeGreaterThanOrEqual(Math.min(most, spacing / 6))
    }
  })

  it('is drawn on tiles and told of in water heights', async () => {
    const north = [0, 1, 2].map((k) => bank[k] + ((k === 1 ? 1 : 0) - bank[1] * bank[k]) / Math.hypot(bank[0], bank[2]) * 400 / radius) as Vec3
    await ground.prepare(tileAt('earth', north, 16), 1)
    const { surface, above } = ground.wet!(north, 1)
    expect(ground.height(north, 1)).toBe(surface)
    // The bed lies as far below the water as `above` says.
    expect(surface + above).toBeLessThan(surface - 3)
  })

  it('lies before the mission on its shore, which starts on dry level ground', async () => {
    await ground.prepare(tileAt('earth', bank, 16), 1)
    const { above, surface } = ground.wet!(bank, 1)
    expect(above).toBeGreaterThan(3)
    expect(surface).toBeGreaterThan(100)
    // 400 m north.
    const north = [0, 1, 2].map((k) => bank[k] + ((k === 1 ? 1 : 0) - bank[1] * bank[k]) / Math.hypot(bank[0], bank[2]) * 400 / radius) as Vec3
    await ground.prepare(tileAt('earth', north, 16), 1)
    expect(ground.wet!(north, 1).above).toBeLessThan(-3)
  })
})

describe('all water of the invented Earth', () => {
  it('reaches into every cell of its map, also by a corner', () => {
    const corner = tilePoint(tileAt('earth', at(30, 40), 8), 0, 0)
    const [lat, lon] = [Math.asin(corner[1]), Math.atan2(-corner[2], corner[0])].map((angle) => angle * 180 / Math.PI)
    const aside = (north: number, east: number) => at(lat + north / 111_195, lon + east / 111_195 / Math.cos(lat * Math.PI / 180))
    let reached = 0
    for (const far of [2000, 2300, 2600, 2900]) {
      for (let angle = 0; angle < 2 * Math.PI; angle += 0.1) {
        const middle = aside(far * Math.sin(angle), far * Math.cos(angle))
        const place = [Math.asin(middle[1]) * 2 / Math.PI, Math.atan2(-middle[2], middle[0]) / Math.PI].map((value) => Math.round(value * 32767))
        const { carve } = openRivers('earth', RADIUS, 1969, new Int16Array(1), Int16Array.from([...place, 200, 100]))
        const beds = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([n, e]) => carve(aside(n, e), 1, 100, () => 100)?.bed ?? 100)
        expect(Math.max(...beds) - Math.min(...beds), `${far} m, ${angle}`).toBeLessThan(1)
        if (beds[0] < 99) reached++
      }
    }
    expect(reached).toBeGreaterThan(20)
  })

  it('has no cliff between two bends of a steep river', async () => {
    const { carve } = openRivers('earth', RADIUS, 1969, ...await watersOfEarth())
    let most = 0
    for (let east = -2000; east <= 2000; east += 100) {
      let before = NaN
      for (let north = -2000; north <= 2000; north += 2) {
        const bed = carve(at(57.451 + north / 111_195, 13.097 + east / 59_830), 1, 900, () => 900)?.bed ?? 900
        most = Math.max(most, Math.abs(bed - before) || 0)
        before = bed
      }
    }
    expect(most).toBeGreaterThan(0)
    expect(most).toBeLessThan(4)
  })

  it('ends every river in the sea, a lake at its own level or another river', async () => {
    const [rivers, lakes] = await watersOfEarth()
    const place = (lat: number, lon: number) => at(lat / 32767 * 90, lon / 32767 * 180)
    const held = Array.from({ length: lakes.length / 4 }, (_, i) => ({ middle: place(lakes[i * 4], lakes[i * 4 + 1]), reach: lakes[i * 4 + 2] * 10, level: lakes[i * 4 + 3] }))
    let ends = 0
    for (let i = 1; i < rivers.length;) {
      const [count, joins] = rivers.subarray(i, i += 3)
      const [lat, lon, , level] = rivers.subarray((i += 4 * count) - 4, i)
      if (joins >= 0 || level <= 0) continue
      const end = place(lat, lon)
      ends++
      const into = held.filter(({ middle, reach }) => Math.hypot(...middle.map((value, k) => value - end[k])) * RADIUS < reach)
      expect(into.length).toBeGreaterThan(0)
      // It is that low before the shore, too.
      const before = rivers[i - 5]
      for (const lake of into) expect([lake.level, before]).toEqual([level, level])
    }
    expect(ends).toBeGreaterThan(0)
  })
})
