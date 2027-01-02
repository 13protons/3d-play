/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import manifest from '../../../../public/data/bodies/earth/manifest.json'
import ascent from '../../../../public/data/scenarios/two-stage-ascent.json'
import lakeShore from '../../../../public/data/scenarios/lake-shore.json'
import mountains from '../../../../public/data/scenarios/mountain-valley.json'
import riverBank from '../../../../public/data/scenarios/river-bank.json'
import inner from '../../../../public/data/scenarios/inner-solar-system.json'
import threeBodies from '../../../../public/data/scenarios/sun-earth-moon.json'
import { fromBodyFixed, toBodyFixed } from '../bodyFrame'
import { CUBE_FACES, directionToFace, faceToDirection, tileAt, tileEdgeMeters } from '../cube'
import type { Vec3 } from '../cube'
import { openGround } from '../ground'
import type { Ground } from '../ground'
import { BLOCK, SLAB } from '../launchPad'
import { FINEST_LEVEL } from '../select'
import { buildTile, heightAt, pointSpacing, standingAt } from '../tile'
import { meetGround } from '../../vehicle/terrainContact'
import { HeldGround } from '../contact'

const RADIUS = manifest.physics.radius
const SPIN = { rotationPhase: ascent.bodies.earth.rotationPhase, angularVelocity: manifest.physics.angularVelocity, axialTilt: manifest.physics.axialTilt }
// Where the scenarios that start on the pad stand the craft.
const START = ascent.vehicles[0].position.local.map((value) => value / RADIUS) as Vec3
const PAD = toBodyFixed(START, SPIN, 0)

/** The direction some metres east and north of the pad. */
function near(east: number, north: number): Vec3 {
  const [x, y, z] = PAD
  const flat = Math.hypot(x, z)
  const e = [z / flat, 0, -x / flat]
  const n = [-x * y / flat, flat, -z * y / flat]
  return [0, 1, 2].map((i) => PAD[i] + (e[i] * east + n[i] * north) / RADIUS) as Vec3
}

describe('ground of the invented Earth', () => {
  let ground: Ground
  beforeAll(async () => {
    ground = await openGround('earth', manifest, async (path) => new Uint8Array(await readFile(`public${path}`)).buffer)
  })

  it('stands the pad on level dry land with the sea to the east', async () => {
    for (const [e, n] of [[0, 0], [60, 0], [-60, 0], [0, 60], [0, -60], [1000, 0], [2500, 0]]) await ground.prepare(tileAt('earth', near(e, n), 16), 1)
    const { height } = manifest.terrain.launchPad
    // Craft stand on the concrete, and the ground that is drawn lies level under and around it.
    const at = (e: number, n: number) => {
      const tile = buildTile(ground, tileAt('earth', near(e, n), FINEST_LEVEL), null)
      return { stands: standingAt(tile, near(e, n), RADIUS), shows: heightAt(tile, near(e, n)), most: tile.maxHeight }
    }
    for (const [e, n] of [[0, 0], [2, 0], [-2, 2], [0, -2]]) expect(at(e, n).stands).toBeCloseTo(height + BLOCK.top, 4)
    for (const [e, n] of [[30, 0], [-30, 30], [0, -40]]) expect(at(e, n).stands).toBeCloseTo(height + SLAB.top, 4)
    for (const [e, n] of [[0, 0], [16, 5], [30, 0], [50, -50], [-55, 0]]) {
      expect(at(e, n).shows).toBeCloseTo(height, 4)
      expect(at(e, n).most).toBeGreaterThanOrEqual(at(e, n).stands)
    }
    // The water starts about 2 km away.
    expect(ground.height(near(1000, 0), 1)).toBeGreaterThan(0)
    expect(ground.height(near(2500, 0), 1)).toBe(0)
  })

  it('keeps the pad off the edges of tiles, where levels of detail meet', () => {
    const { u, v } = directionToFace(PAD)
    for (let lod = 10; lod <= FINEST_LEVEL; lod++) for (const at of [u, v]) {
      const across = ((at + 1) / 2 * 2 ** lod) % 1
      expect(Math.min(across, 1 - across) * tileEdgeMeters(RADIUS, lod), `level ${lod}`).toBeGreaterThan(40)
    }
  })

  it('has the concrete just where it is drawn, up to its edges, and lands a craft there', async () => {
    const { height, latitude, longitude } = manifest.terrain.launchPad
    const [lat, lon] = [latitude, longitude].map((degrees) => degrees * Math.PI / 180)
    const up: Vec3 = [Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon)]
    const east: Vec3 = [-Math.sin(lon), 0, -Math.cos(lon)]
    const north: Vec3 = [-Math.sin(lat) * Math.cos(lon), Math.cos(lat), Math.sin(lat) * Math.sin(lon)]
    const over = (e: number, n: number, rise: number) => [0, 1, 2].map((k) => (up[k] + (east[k] * e + north[k] * n) / RADIUS) * (RADIUS + height + rise)) as Vec3
    const held = new HeldGround('earth', RADIUS, 0, 9000)
    for (const e of [-90, -45, 0, 45, 90]) {
      for (const n of [-90, -45, 0, 45, 90]) {
        const id = tileAt('earth', over(e, n, 0), FINEST_LEVEL)
        await ground.prepare(id, 1)
        held.add(buildTile(ground, id, null))
      }
    }
    const relief = { held, radius: RADIUS, lowest: -11_000, spin: { rotationPhase: 0, angularVelocity: 0, axialTilt: 0 } }
    const fly = (start: Vec3, end: Vec3, seconds: number) => {
      const velocity = end.map((value, k) => (value - start[k]) / seconds) as Vec3
      return meetGround(relief, {
        start: { position: start, velocity }, end: { position: end, velocity }, startTime: 0, endTime: seconds,
        clearance: 5, thrustProducing: false, footing: null, speedThreshold: 10,
      })
    }
    for (const [e, n, top] of [
      [15.9, 0, BLOCK.top], [-15.5, 3, BLOCK.top], [0, -12.5, BLOCK.top], [15.9, 15.9, BLOCK.top], [-15.9, 15.9, BLOCK.top],
      [16.1, 0, SLAB.top], [0, 18, SLAB.top], [-20, -20, SLAB.top], [49.9, 49.9, SLAB.top], [50.1, 0, 0], [0, -53, 0],
    ]) {
      expect(held.height(over(e, n, 0))).toBeCloseTo(height + top, 2)
      const landing = fly(over(e, n, top + 7), over(e, n, top + 3), 1)
      expect(landing.type, `${e} m east, ${n} m north`).toBe('landed')
      if (landing.type === 'landed') expect(Math.hypot(...landing.footing.point) - RADIUS).toBeCloseTo(height + top, 2)
    }
    // Into the side of the deck, and low over it.
    expect(fly(over(-40, 0, 9), over(40, 0, 9), 10).type).toBe('crashed')
    expect(fly(over(-40, 0, BLOCK.top + 6), over(40, 0, BLOCK.top + 6), 10).type).toBe('flying')
    // Sliding on the slab under weak thrust, and lifting off it, into the side of the deck.
    const push = (from: [number, number, number], to: [number, number, number]) => {
      const [start, end] = [over(...from), over(...to)]
      const velocity = end.map((value, k) => value - start[k]) as Vec3
      const point = over(from[0], from[1], SLAB.top)
      return meetGround(relief, {
        start: { position: start, velocity }, end: { position: end, velocity }, startTime: 0, endTime: 1,
        clearance: 5, thrustProducing: true, footing: { point, normal: point.map((value) => value / Math.hypot(...point)) as Vec3 }, speedThreshold: 10,
      }).type
    }
    expect(push([17, 0, SLAB.top + 5], [15, 0, SLAB.top + 4.9])).toBe('crashed')
    expect(push([17, 0, SLAB.top + 5], [15, 0, SLAB.top + 6])).toBe('crashed')
    expect(push([20, 0, SLAB.top + 5], [18, 0, SLAB.top + 4.9])).toBe('flying')
    expect(push([52, 0, 5], [48, 0, 4.9])).toBe('flying')
  })

  it('places the pad under the craft, on the levelled ground', () => {
    const [{ model, position, north }] = ground.models
    expect(model).toBe('launchPad')
    const reach = Math.hypot(...position)
    expect(reach).toBeCloseTo(RADIUS + manifest.terrain.launchPad.height, 3)
    // Within a metre of where the craft starts, and north lies flat and towards the pole.
    expect(Math.hypot(...position.map((value, i) => value / reach - PAD[i])) * RADIUS).toBeLessThan(1)
    expect(position.reduce((sum, value, i) => sum + value * north[i], 0) / reach).toBeCloseTo(0, 9)
    expect(north[1]).toBeGreaterThan(0.9)
  })

  it('keeps the depth under the sea, so that a shore can run between points', async () => {
    const id = tileAt('earth', near(2000, 0), 12)
    await ground.prepare(id, 2 * pointSpacing(RADIUS, 12))
    const { heights, beds } = buildTile(ground, id, null)
    expect(Math.min(...beds!)).toBeLessThan(-1)
    expect(Math.max(...beds!)).toBeGreaterThan(1)
    beds!.forEach((bed, i) => expect(heights[i]).toBe(Math.max(0, bed)))
  })

  it('starts the craft of each scenario on the pad moving with it', () => {
    const [before, after] = [-1, 1].map((time) => fromBodyFixed(PAD, SPIN, time))
    const pad = after.map((value, i) => (value - before[i]) / 2 * RADIUS)
    for (const { bodies, vehicles } of [ascent, inner, threeBodies]) {
      expect(bodies.earth.rotationPhase).toBe(SPIN.rotationPhase)
      expect(vehicles[0].position).toEqual(ascent.vehicles[0].position)
      // In the plane the Moon moves in, or no launch direction leads straight to it.
      expect(vehicles[0].position.local[1]).toBe(bodies.earth.position.local[1])
      const over = vehicles[0].velocity.map((value, i) => value - bodies.earth.velocity[i] - pad[i])
      expect(Math.hypot(...over)).toBeLessThan(0.1)
    }
  })

  it.each([lakeShore, riverBank, mountains])('starts the craft of $id on the ground, moving with it', async ({ bodies, vehicles }) => {
    const spin = { ...SPIN, rotationPhase: bodies.earth.rotationPhase }
    const local = vehicles[0].position.local as Vec3
    const reach = Math.hypot(...local)
    const up = toBodyFixed(local.map((value) => value / reach) as Vec3, spin, 0)
    await ground.prepare(tileAt('earth', up, FINEST_LEVEL), 1)
    // At the reference radius, from where a craft at rest is put on the ground, or on the ground itself.
    expect(Math.min(Math.abs(reach - RADIUS), Math.abs(reach - RADIUS - ground.height(up, 1)))).toBeLessThan(0.1)
    const [before, after] = [-1, 1].map((time) => fromBodyFixed(up, spin, time))
    const over = vehicles[0].velocity.map((value, i) => value - bodies.earth.velocity[i] - (after[i] - before[i]) / 2 * reach)
    expect(Math.hypot(...over)).toBeLessThan(0.1)
  })

  it('knows how far off every large tile is, as one that does not would never get finer', async () => {
    const wrong: string[] = []
    for (let lod = 2; lod <= 6; lod++) for (const face of CUBE_FACES) for (let y = 0; y < 2 ** lod; y++) for (let x = 0; x < 2 ** lod; x++) {
      const id = { bodyId: 'earth', face, lod, x, y }
      await ground.prepare(id, 2 * pointSpacing(RADIUS, lod))
      if (!Number.isFinite(ground.hidden!(id, 2 * pointSpacing(RADIUS, lod)))) wrong.push(`${face} ${lod} ${x} ${y}`)
    }
    expect(wrong).toEqual([])
  })

  it('goes on without rivers when their file is damaged', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    // It says it has 500 courses of 1000 points, and ends there.
    const damaged = await openGround('earth', manifest, async (path) => path === manifest.terrain.rivers
      ? Int16Array.from([500, 1000, 700, 0]).buffer
      : new Uint8Array(await readFile(`public${path}`)).buffer)
    expect(error).toHaveBeenCalledWith('No rivers for earth', expect.anything())
    error.mockRestore()
    await damaged.prepare(tileAt('earth', PAD, FINEST_LEVEL), 1)
    expect(damaged.height(PAD, 1)).toBeCloseTo(manifest.terrain.launchPad.height, 4)
    expect(damaged.version).not.toBe(ground.version)
  })

  it('stays within the stated range of tiles of every size around the pad', async () => {
    for (let lod = 0; lod <= 16; lod++) {
      for (const id of [tileAt('earth', near(1500, 700), lod), tileAt('earth', near(4, 4), lod)]) {
        await ground.prepare(id, 2 * pointSpacing(RADIUS, lod))
        const { min, max } = ground.range(id)
        for (let i = 0; i < 400; i++) {
          const at = (index: number, step: number) => ((index + step / 20) / 2 ** lod) * 2 - 1
          const height = ground.height(faceToDirection(id.face, at(id.x, i % 20), at(id.y, Math.floor(i / 20))), 2 * pointSpacing(RADIUS, lod))
          expect(height).toBeGreaterThanOrEqual(min)
          expect(height).toBeLessThanOrEqual(max)
        }
      }
    }
  })
})
