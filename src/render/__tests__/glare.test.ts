import { expect, it } from 'vitest'
import { blurSamples } from '../glare'

it('blurs without making the picture brighter or moving it', () => {
  const samples = blurSamples(10)
  expect(samples.reduce((sum, [, weight]) => sum + weight, 0)).toBeCloseTo(1, 9)
  expect(samples.reduce((sum, [offset, weight]) => sum + offset * weight, 0)).toBeCloseTo(0, 9)
  // As wide as the blur it stands for, with half the samples. Cutting off the tail narrows it a little.
  const width = Math.sqrt(samples.reduce((sum, [offset, weight]) => sum + offset ** 2 * weight, 0))
  expect(width).toBeGreaterThan(3.1)
  expect(width).toBeLessThan(3.4)
  expect(samples.length).toBe(11)
})
