/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it } from 'vitest'
import manifest from '../../../../public/data/bodies/earth/manifest.json'
import ascent from '../../../../public/data/scenarios/two-stage-ascent.json'
import inner from '../../../../public/data/scenarios/inner-solar-system.json'
import threeBodies from '../../../../public/data/scenarios/sun-earth-moon.json'
import { fromBodyFixed, toBodyFixed } from '../bodyFrame'
import { faceToDirection, tileAt } from '../cube'
import type { Vec3 } from '../cube'
import { openGround } from '../ground'
import type { Ground } from '../ground'
import { BLOCK, SLAB } from '../launchPad'
import { FINEST_LEVEL } from '../select'
import { buildTile, heightAt, pointSpacing } from '../tile'

const RADIUS = manifest.physics.radius
const SPIN = { rotationPhase: ascent.bodies.earth.rotationPhase, angularVelocity: manifest.physics.angularVelocity, axialTilt: manifest.physics.axialTilt }
// Where every launch scenario stands the craft.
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
    for (const [e, n] of [[0, 0], [60, 0], [-60, 0], [0, 60], [0, -60], [300, 0], [700, 0]]) await ground.prepare(tileAt('earth', near(e, n), 16), 1)
    const pad = ground.height(near(0, 0), 1)
    const { height } = manifest.terrain.launchPad
    expect(pad).toBe(height + BLOCK.top)
    // On the drawn triangles: level where a craft stands on the block, no slope outside the concrete.
    const drawn = (e: number, n: number) => heightAt(buildTile(ground, tileAt('earth', near(e, n), FINEST_LEVEL), null), near(e, n))
    for (const [e, n] of [[0, 0], [2, 0], [-2, 2], [0, -2]]) expect(drawn(e, n)).toBeCloseTo(pad, 4)
    for (let along = -BLOCK.half; along <= BLOCK.half; along += 2) {
      for (const [e, n] of [[along, BLOCK.half], [along, -BLOCK.half], [BLOCK.half, along], [-BLOCK.half, along]]) expect(drawn(e, n)).toBeCloseTo(height + SLAB.top, 4)
    }
    for (let along = -SLAB.half; along <= SLAB.half; along += 5) {
      for (const [e, n] of [[along, SLAB.half], [along, -SLAB.half], [SLAB.half, along], [-SLAB.half, along]]) expect(drawn(e, n)).toBeCloseTo(height, 4)
    }
    // The water starts about 500 m away.
    expect(ground.height(near(300, 0), 1)).toBeGreaterThan(0)
    expect(ground.height(near(700, 0), 1)).toBe(0)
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
    const id = tileAt('earth', near(500, 0), 12)
    await ground.prepare(id, 2 * pointSpacing(RADIUS, 12))
    const { heights, beds } = buildTile(ground, id, null)
    expect(Math.min(...beds!)).toBeLessThan(-1)
    expect(Math.max(...beds!)).toBeGreaterThan(1)
    beds!.forEach((bed, i) => expect(heights[i]).toBe(Math.max(0, bed)))
  })

  it('starts the craft of each launch scenario moving with the pad', () => {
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
