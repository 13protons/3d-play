import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import { faceToDirection, tileAt } from '../../sim/terrain/cube'
import type { TerrainTile } from '../../sim/terrain/messages'
import { TILE_STRIDE } from '../../sim/terrain/tile'
import { clampOutsideSphere, leastCameraRadius } from '../cameraClamp'

describe('clampOutsideSphere', () => {
  it('pushes a point inside the sphere out to its surface along the same radial', () => {
    const point = new Vector3(2, 0, 0)
    clampOutsideSphere(point, 0, 0, 0, 10)
    expect(point.length()).toBeCloseTo(10, 6)
    expect(point.x).toBeCloseTo(10, 6)
  })

  it('leaves a point outside the sphere untouched', () => {
    const point = new Vector3(20, 0, 0)
    clampOutsideSphere(point, 0, 0, 0, 10)
    expect(point.x).toBe(20)
  })

  it('clamps against an off-origin centre, preserving direction', () => {
    // 2 units below an off-origin centre, inside radius 4 → pushed to 4 below it.
    const point = new Vector3(5, 3, 0)
    clampOutsideSphere(point, 5, 5, 0, 4)
    expect(point.x).toBeCloseTo(5, 6)
    expect(point.y).toBeCloseTo(1, 6)
  })
})

describe('leastCameraRadius', () => {
  const MOON = 1_737_400
  const direction = faceToDirection('pz', 0.31, -0.47)
  const ground = (height: (column: number) => number) => ({
    id: tileAt('moon', direction, 9),
    heights: Float32Array.from({ length: TILE_STRIDE ** 2 }, (_, i) => height((i % TILE_STRIDE) - 1)),
  }) as TerrainTile

  it('keeps the camera above ground that is 3 km below the reference sphere without lifting it 3 km', () => {
    const least = leastCameraRadius(MOON, direction, ground(() => -3000))
    const camera = new Vector3(...direction).setLength(MOON - 2990)
    clampOutsideSphere(camera, 0, 0, 0, least)
    expect(camera.length()).toBeCloseTo(MOON - 2990, 6)
    camera.setLength(MOON - 3010)
    clampOutsideSphere(camera, 0, 0, 0, least)
    expect(camera.length()).toBeCloseTo(MOON - 2998, 6)
  })

  it('reads the height right under the camera', () => {
    const tile = ground((column) => column * 10)
    const column = ((0.31 + 1) / 2 * 2 ** 9 - tile.id.x) * 32
    expect(leastCameraRadius(MOON, direction, tile)).toBeCloseTo(MOON + 2 + column * 10, 3)
  })

  it('goes by the reference sphere where no ground is held', () => {
    expect(leastCameraRadius(MOON, direction, undefined)).toBe(MOON + 2)
  })
})
