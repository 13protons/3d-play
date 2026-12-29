import { describe, expect, it } from 'vitest'
import { heightStretch, UNDER_TILES } from '../terrain/terrainLodPolicy'

describe('heightStretch', () => {
  it('leaves near ground true, and never raises mountains to the camera or lets the sphere show', () => {
    for (const [radius, highest, lowest] of [[6_371_000, 9000, 0], [1_737_400, 10_800, -9200]]) {
      expect(heightStretch(radius, radius + 100_000)).toBe(1)
      for (let height = 20_000; height < 1e9; height *= 1.3) {
        const stretch = heightStretch(radius, radius + height)
        expect(highest * stretch).toBeLessThan(height)
        expect(radius * (1 - (1 - UNDER_TILES) * stretch)).toBeLessThan(radius + lowest * stretch)
      }
    }
  })
})
