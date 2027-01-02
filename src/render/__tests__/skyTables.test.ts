import { expect, it } from 'vitest'
import { looksTheSame } from '../sky/atmosphere'

it('redraws the sky for a height that moves the horizon, and always across the top of the air', () => {
  const same = (drawn: number, h: number) => looksTheSame(drawn, h, 6371, 100)
  expect(same(0.1, 0.101)).toBe(true)
  expect(same(0.1, 0.12)).toBe(false)
  expect(same(50, 50.1)).toBe(true)
  expect(same(99.95, 100.08)).toBe(false)
  expect(same(100.08, 99.95)).toBe(false)
  // Just above the top its edge moves fast.
  expect(same(100.01, 100.03)).toBe(false)
  expect(same(99.9999, 100.0001)).toBe(false)
  expect(same(400, 400.1)).toBe(true)
})
