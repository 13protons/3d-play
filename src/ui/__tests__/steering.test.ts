import { describe, expect, it } from 'vitest'
import { steeringFor } from '../steering'

describe('steeringFor', () => {
  it('pitches as W does when dragged up, and yaws as A does when dragged right', () => {
    expect(steeringFor(0, -60).pitch).toBeCloseTo(1)
    expect(steeringFor(60, 0).yaw).toBeCloseTo(-1)
  })

  it('turns slowly for a short drag, and never faster than a key does', () => {
    expect(steeringFor(33, 0).yaw).toBeCloseTo(-0.5)
    const { pitch, yaw } = steeringFor(300, 300)
    expect(Math.hypot(pitch, yaw)).toBeCloseTo(1)
  })

  it('ignores a finger that only rests there', () => {
    expect(steeringFor(4, 3)).toEqual({ pitch: 0, yaw: 0 })
  })
})
