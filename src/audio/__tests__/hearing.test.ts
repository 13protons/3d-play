import { describe, expect, it } from 'vitest'
import { airAt, airRush, engineMix, heard, insideCone, nextDelay, sideStrain, throughHull, transonicShake, voiceLevel, servoSpeeds } from '../hearing'

describe('hearing', () => {
  it('arrives late and dull from far away', () => {
    const near = heard(20, 1)
    const far = heard(20000, 1)
    expect(far.delay).toBeCloseTo(58.8, 1)
    expect(near.cutoff).toBeGreaterThan(15000)
    expect(far.cutoff).toBeLessThan(300)
  })

  it('is silent in space', () => {
    expect(heard(100, airAt(90000)).gain).toBe(0)
    expect(heard(100, 0).gain).toBe(0)
    expect(heard(100, 1).gain).toBe(1)
  })

  it('brings the crackle in last', () => {
    const low = engineMix(0.3)
    expect(low.deep).toBeGreaterThan(low.body)
    expect(low.body).toBeGreaterThan(low.near)
    expect(engineMix(0)).toEqual({ deep: 0, body: 0, near: 0 })
    expect(engineMix(1)).toEqual({ deep: 1, body: 1, near: 1 })
  })

  it('hears wind by the pressure of the air, up to a limit', () => {
    expect(airRush(0)).toBe(0)
    expect(airRush(20000)).toBeGreaterThan(0.5)
    expect(airRush(500000)).toBe(1)
  })

  it('shakes around the speed of sound only', () => {
    expect([0.5, 0.8, 1, 1.2, 3].map(transonicShake)).toEqual([0, expect.closeTo(0), 1, expect.closeTo(0), 0])
  })

  it('shakes a light craft more than a heavy one', () => {
    expect(sideStrain(20000, 10000)).toBeGreaterThan(sideStrain(20000, 100000))
    expect(sideStrain(0, 10000)).toBe(0)
    expect(sideStrain(1e9, 10000)).toBe(1)
  })

  it('leaves the sound behind when faster than it', () => {
    const up = [0, 1, 0] as const
    expect(insideCone([0, 50, 0], up, 0.9)).toBe(1)
    expect(insideCone([0, 50, 0], up, 1.5)).toBe(0)
    expect(insideCone([0, -50, 0], up, 1.5)).toBe(1)
    // At Mach 2 the cone opens 30 degrees to each side.
    const at = (degrees: number) => [Math.sin((degrees * Math.PI) / 180), -Math.cos((degrees * Math.PI) / 180), 0] as const
    expect(insideCone(at(20), up, 2)).toBe(1)
    expect(insideCone(at(40), up, 2)).toBe(0)
  })

  it('hears the hull more as the sound outside is lost, and from any distance', () => {
    expect(throughHull(0, 50)).toBeGreaterThan(2 * throughHull(1, 50))
    expect(throughHull(0, 10000)).toBeGreaterThan(0.5)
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

describe('servoSpeeds', () => {
  it('goes by how fast each one turns, either way, and is still when it only holds', () => {
    const speeds = servoSpeeds([['fin', 0], ['engine', 0, 0], ['held', 0.1], ['pitch', 0, 0]], [['fin', -0.013], ['engine', 0.3, 0.4], ['held', 0.1001], ['new', 1], ['pitch', 0, 0.013]], 0.1)
    expect(speeds.get('fin')).toBeCloseTo(0.5)
    expect(speeds.get('pitch')).toBeCloseTo(0.5)
    expect(speeds.get('engine')).toBe(1)
    expect(speeds.get('held')).toBe(0)
    expect(speeds.get('new')).toBe(0)
  })
})
