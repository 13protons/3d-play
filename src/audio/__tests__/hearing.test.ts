import { describe, expect, it } from 'vitest'
import { airRush, engineMix, heard, nextDelay, voiceLevel } from '../hearing'

describe('hearing', () => {
  it('arrives late and dull from far away', () => {
    const near = heard(20, 0, 0)
    const far = heard(20000, 0, 0)
    expect(far.delay).toBeCloseTo(58.8, 1)
    expect(near.cutoff).toBeGreaterThan(15000)
    expect(far.cutoff).toBeLessThan(300)
  })

  it('is silent when either end is in space', () => {
    expect(heard(100, 90000, 90000).gain).toBe(0)
    expect(heard(90000, 90000, 0).gain).toBe(0)
    expect(heard(100, 0, 0).gain).toBe(1)
  })

  it('brings the crackle in last', () => {
    const low = engineMix(0.3)
    expect(low.deep).toBeGreaterThan(low.body)
    expect(low.body).toBeGreaterThan(low.near)
    expect(engineMix(0)).toEqual({ deep: 0, body: 0, near: 0 })
    expect(engineMix(1)).toEqual({ deep: 1, body: 1, near: 1 })
  })

  it('hears no wind standing still or in space', () => {
    expect(airRush(0, 0)).toBe(0)
    expect(airRush(90000, 7000)).toBeLessThan(0.02)
    expect(airRush(10000, 450)).toBeGreaterThan(0.5)
  })

  it('always plays the first voice, and all of them at full intensity', () => {
    expect(voiceLevel(0, 0)).toBe(1)
    expect(voiceLevel(0.4, 0.3)).toBe(0)
    expect(voiceLevel(0.8, 1)).toBeCloseTo(1, 9)
  })

  it('lowers the pitch of a receding source by the right amount', () => {
    // 170 m/s away is half the speed of sound: half a second of delay per second.
    expect(nextDelay(1, 1.05, 17, 0.1) - 1).toBeCloseTo(0.05, 6)
  })

  it('barely moves the pitch when only the listener moves', () => {
    const after = nextDelay(1, 1.4, 0, 0.1)
    expect(after - 1).toBeCloseTo(0.003, 6)
  })

  it('never plays backwards', () => {
    expect(nextDelay(5, 0, -5000, 0.1)).toBeGreaterThan(4.9)
  })
})
