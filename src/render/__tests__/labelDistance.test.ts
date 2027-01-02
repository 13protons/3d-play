import { expect, it } from 'vitest'
import { labelDistance } from '../labelDistance'

it('labels what is around, in steps that can be read', () => {
  expect(labelDistance(20)).toBeNull()
  expect(labelDistance(324)).toBe('320 m')
  expect(labelDistance(997)).toBe('1.0 km')
  expect(labelDistance(4120)).toBe('4.1 km')
  expect(labelDistance(12_000)).toBeNull()
})
