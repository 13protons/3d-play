import { describe, it, expect } from 'vitest'
import { WARP_RATES, maxWarpRate, nextWarpRate, prevWarpRate } from '../warp'

describe('warp rates', () => {
  it('has rates in ascending order', () => {
    for (let i = 1; i < WARP_RATES.length; i++) {
      expect(WARP_RATES[i]).toBeGreaterThan(WARP_RATES[i - 1])
    }
  })

  it('starts at 1x', () => {
    expect(WARP_RATES[0]).toBe(1)
  })
})

describe('maxWarpRate', () => {
  it('holds a low-flying craft to 1000x', () => {
    expect(maxWarpRate(150_000, 0, true)).toBe(1000)
  })

  it('holds a craft below 1000 km to 10000x', () => {
    expect(maxWarpRate(200_000, 0, true)).toBe(10000)
    expect(maxWarpRate(999_000, 0, true)).toBe(10000)
  })

  it('slows down ahead of the line when heading in fast', () => {
    expect(maxWarpRate(60_000_000, 5000, true)).toBe(100000)
    expect(maxWarpRate(50_000_000, 5000, true)).toBe(10000)
    expect(maxWarpRate(5_000_000, 5000, true)).toBe(1000)
  })

  it('allows every rate higher up, or while sitting on the ground', () => {
    expect(maxWarpRate(1_000_000, 0, true)).toBe(100000)
    expect(maxWarpRate(0, 0, false)).toBe(100000)
  })
})

describe('nextWarpRate', () => {
  it('steps up through rates', () => {
    expect(nextWarpRate(1)).toBe(5)
    expect(nextWarpRate(5)).toBe(10)
    expect(nextWarpRate(100)).toBe(1000)
  })

  it('clamps at max', () => {
    expect(nextWarpRate(100000)).toBe(100000)
  })

  it('returns first rate for unknown values', () => {
    expect(nextWarpRate(42)).toBe(1)
  })
})

describe('prevWarpRate', () => {
  it('steps down through rates', () => {
    expect(prevWarpRate(100000)).toBe(10000)
    expect(prevWarpRate(5)).toBe(1)
  })

  it('clamps at min', () => {
    expect(prevWarpRate(1)).toBe(1)
  })

  it('returns first rate for unknown values', () => {
    expect(prevWarpRate(42)).toBe(1)
  })
})
