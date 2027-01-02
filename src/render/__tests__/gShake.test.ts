import { expect, it } from 'vitest'
import { feltG, gShake } from '../gShake'

const level: [number, number, number, number] = [0, 0, 0, 1]

it('feels thrust and air, but not gravity or the ground', () => {
  const flying = { surfaceState: 'flying' as const, mass: 1000, orientation: level }
  expect(feltG(flying)).toBe(0)
  expect(feltG({ ...flying, thrustBody: [0, 0, 4 * 9806.65] })).toBeCloseTo(4, 9)
  expect(feltG({ ...flying, thrustBody: [0, 0, 4 * 9806.65], aeroForceWorld: [0, 0, -9806.65] })).toBeCloseTo(3, 9)
  expect(feltG({ ...flying, surfaceState: 'landed', thrustBody: [0, 0, 9806.65] })).toBe(0)
  expect(feltG({ ...flying, heldUp: true, thrustBody: [0, 0, 5000] })).toBe(0)
})

it('shakes in proportion to the g, up to a limit', () => {
  expect(Math.hypot(...gShake(0, 1.3))).toBe(0)
  gShake(4, 1.3).forEach((angle, i) => expect(angle).toBeCloseTo(4 * gShake(1, 1.3)[i], 12))
  expect(gShake(500, 1.3)).toEqual(gShake(12, 1.3))
})
