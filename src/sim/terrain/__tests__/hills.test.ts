/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it } from 'vitest'
import manifest from '../../../../public/data/bodies/earth/manifest.json'
import { faceToDirection, tileAt } from '../cube'
import type { Vec3 } from '../cube'
import { openGround } from '../ground'
import type { Ground } from '../ground'
import { HILL_SLOPE, openHills } from '../hills'
import type { Hills } from '../hills'
import { MapLayers } from '../mapLayers'
import { padFrame } from '../launchPad'
import type { TerrainTile } from '../messages'
import { buildTile, heightAt, pointSpacing } from '../tile'

const RADIUS = manifest.physics.radius
const load = async (path: string) => new Uint8Array(await readFile(`public${path}`)).buffer
/** East and south in km from longitude 0 and the north pole, as in areas.svg. */
const place = (x: number, y: number): Vec3 => {
  const [lat, lon] = [Math.PI / 2 - y * 1000 / RADIUS, x * 1000 / RADIUS]
  return [Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon)]
}
const metres = (direction: Vec3) => direction.map((value) => value * RADIUS) as Vec3
/** The most rugged country of the launch continent. */
const MOUNTAINS = [16150, 8300]

describe('hills drawn from the seed', () => {
  let ground: Ground
  let hills: Hills
  beforeAll(async () => {
    ground = await openGround('earth', manifest, load)
    const maps = await MapLayers.open(manifest.terrain.maps, load)
    hills = openHills(RADIUS, manifest.terrain.seed, maps.index, (direction) => maps.height(direction, Infinity))
  })
  const at = (direction: Vec3, mapped = 3000, feature = 1) => hills.height(direction, metres(direction), feature, mapped)

  it('stands high in rugged country and hardly ever climbs faster than tile bounds allow', () => {
    let [low, high, steeper] = [0, 0, 0]
    for (let i = 0; i < 20_000; i++) {
      const [x, y] = [MOUNTAINS[0] + (i % 200) * 1.313, MOUNTAINS[1] + Math.floor(i / 200) * 1.177]
      const here = at(place(x, y))
      low = Math.min(low, here)
      high = Math.max(high, here)
      if (Math.max(Math.abs(at(place(x + 0.01, y)) - here), Math.abs(at(place(x, y + 0.01)) - here)) / 10 > HILL_SLOPE) steeper++
    }
    expect(high - low).toBeGreaterThan(2000)
    expect(steeper).toBeLessThan(20)
  })

  it('leaves the sea, and ground the maps know in detail, alone', () => {
    expect(at(place(MOUNTAINS[0], MOUNTAINS[1]), 0)).toBe(0)
    // Detail that changes the ground by under 3 m was not kept, so gentle hills show through there.
    expect(Math.abs(at(padFrame(manifest.terrain.launchPad).up, manifest.terrain.launchPad.height))).toBeLessThan(6)
    for (let i = 0; i < 2000; i++) expect(at(place(MOUNTAINS[0] + i * 0.1, MOUNTAINS[1]), 5)).toBeGreaterThan(-5)
  })

  it('meets across the edge of two faces', () => {
    for (let i = 0; i < 200; i++) {
      const v = i / 100 - 1
      const [a, b] = [faceToDirection('nx', 1 - 1e-9, v), faceToDirection('nx', 1 + 1e-9, v)]
      expect(Math.abs(at(a) - at(b))).toBeLessThan(0.05)
    }
  })

  it('stays within the range stated for tiles of every size', async () => {
    for (let lod = 2; lod <= 16; lod++) for (const [x, y] of [MOUNTAINS, [16300, 8310]]) {
      const id = tileAt('earth', place(x, y), lod)
      const feature = 2 * pointSpacing(RADIUS, lod)
      await ground.prepare(id, feature)
      const { min, max } = ground.range(id)
      for (let i = 0; i < 900; i++) {
        const part = (index: number, step: number) => ((index + (step + 0.5) / 30) / 2 ** lod) * 2 - 1
        const direction = faceToDirection(id.face, part(id.x, i % 30), part(id.y, Math.floor(i / 30)))
        for (const detail of lod < 9 ? [feature] : [feature, 1]) {
          const height = ground.height(direction, detail)
          expect(height).toBeGreaterThanOrEqual(min)
          expect(height).toBeLessThanOrEqual(max)
        }
      }
    }
  })

  it('owns up in coarse tiles to the mountains they leave out', async () => {
    let tile: TerrainTile | null = null
    for (let lod = 0; lod <= 12; lod++) {
      const id = tileAt('earth', place(16281, 8310), lod)
      await ground.prepare(id, lod < 6 ? 2 * pointSpacing(RADIUS, lod) : 60)
      tile = buildTile(ground, id, tile)
      let off = 0
      for (let i = 0; i < 400; i++) {
        const part = (index: number, step: number) => ((index + (step + 0.5) / 20) / 2 ** lod) * 2 - 1
        const direction = faceToDirection(id.face, part(id.x, i % 20), part(id.y, Math.floor(i / 20)))
        // Only the tile's own maps are here, and those of a large one are many.
        if (lod >= 6) off = Math.max(off, Math.abs(ground.height(direction, 60) - heightAt(tile, direction)))
      }
      expect(off).toBeLessThan(3 * tile.heightError)
    }
  })
})
