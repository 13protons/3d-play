import { describe, expect, it } from 'vitest'
import { warpRateToward } from '../warp'

describe('warpRateToward', () => {
  it('uses the top rate when the target is far away', () => {
    expect(warpRateToward(1_000_000)).toBe(100000)
  })

  it('steps down as the target approaches and ends at real time', () => {
    expect(warpRateToward(600)).toBe(1000)
    expect(warpRateToward(30)).toBe(50)
    expect(warpRateToward(1)).toBe(1)
    expect(warpRateToward(-5)).toBe(1)
  })
})
