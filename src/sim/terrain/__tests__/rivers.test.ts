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
import { openRivers } from '../rivers'
import type { River } from '../rivers'
import { buildTile, pointSpacing, TILE_SEGMENTS, TILE_STRIDE } from '../tile'

const RADIUS = 6_371_000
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
  const { radius, angularVelocity, axialTilt } = manifest.physics
  const { position } = mission.vehicles[0]
  const bank = toBodyFixed(position.local.map((value) => value / radius) as Vec3, { rotationPhase: mission.bodies.earth.rotationPhase, angularVelocity, axialTilt }, 0)
  beforeAll(async () => {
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
