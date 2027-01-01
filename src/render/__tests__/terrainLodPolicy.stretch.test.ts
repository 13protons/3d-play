import { expect, it } from 'vitest'
import { heightStretch, SURFACE_CLEARANCE, UNDER_TILES } from '../terrain/terrainLodPolicy'

it('stretches no mountain up to the orbital camera, and no crater down to the sphere under the tiles', () => {
  for (const [radius, highest, lowest] of [[6_371_000, 9000, 0], [1_737_400, 10_800, -9200]]) {
    for (let distance = radius * SURFACE_CLEARANCE; distance < 1e9; distance *= 1.01) {
      const stretch = heightStretch(radius, distance, true)
      expect(stretch).toBeGreaterThanOrEqual(2)
      expect(radius + highest * stretch).toBeLessThan(distance)
      expect(radius * (1 - (1 - UNDER_TILES) * stretch)).toBeLessThan(radius + lowest * stretch)
    }
  }
})

it('leaves a body without terrain as it is, however large', () => {
  expect(heightStretch(71_492_000, 3e8, false)).toBe(1)
})
