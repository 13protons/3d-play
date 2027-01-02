import { Vector3 } from 'three'
import { expect, it } from 'vitest'
import { nearestOutside } from '../nearestOutside'

it('keeps clear of the side of a craft and of both its ends', () => {
  const from = (way: [number, number, number]) => nearestOutside(new Vector3(...way), new Vector3(0, 0, -8), new Vector3(0, 0, 15), 4)
  expect(from([30, 0, 0])).toBeCloseTo(4, 3)
  expect(from([0, 0, 1])).toBeCloseTo(19, 3)
  expect(from([0, 0, -9])).toBeCloseTo(12, 3)
})
