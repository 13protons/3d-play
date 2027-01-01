import { describe, expect, it } from 'vitest'
import type { Vec3 } from '../../sim/terrain/cube'
import { WAVE_LAYERS, WaterMotion, waveSlopes } from '../water'

/** Where a place is in the first layer's repeat, as the shader works it out. */
const phase = (motion: WaterMotion, eye: Vec3, place: Vec3) => place.map((value, axis) => {
  const repeats = (value - eye[axis]) / WAVE_LAYERS[0].size + motion.offsets[0].getComponent(axis)
  return repeats - Math.floor(repeats)
})

describe('waves', () => {
  const place: Vec3 = [-6_371_000, 900_000, 40]
  const eye: Vec3 = [-6_371_050, 900_020, 0]

  it('stay in place on the planet as the camera moves', () => {
    const motion = new WaterMotion()
    motion.follow(eye, 5)
    const before = phase(motion, eye, place)
    const moved: Vec3 = [eye[0] - 300, eye[1] + 41, eye[2] + 7]
    motion.follow(moved, 5)
    phase(motion, moved, place).forEach((value, axis) => expect(value).toBeCloseTo(before[axis], 5))
  })

  it('drift with time, stop with it, and do not race in time warp', () => {
    const motion = new WaterMotion()
    const at = (time: number) => {
      motion.follow([0, 0, 0], time)
      return motion.offsets[0].x
    }
    const { size, drift } = WAVE_LAYERS[0]
    expect(at(1000)).toBe(0)
    expect(at(1000.05)).toBeCloseTo(1 - drift[0] * 0.05 / size, 6)
    expect(at(1000.05)).toBeCloseTo(1 - drift[0] * 0.05 / size, 6)
    expect(at(9000)).toBeCloseTo(1 - drift[0] * 0.15 / size, 6)
  })

  it('are level on average, as steep as they say, and repeat without a seam', () => {
    const slopes = waveSlopes()
    const side = Math.sqrt(slopes.length / 4)
    const mean = [0, 0, 0]
    let [inside, seam] = [0, 0]
    for (let i = 0; i < slopes.length; i += 4) {
      for (let k = 0; k < 3; k++) mean[k] += slopes[i + k] / (side * side)
      const x = i / 4 % side
      const step = Math.abs(slopes[i] - slopes[x === side - 1 ? i - 4 * (side - 1) : i + 4])
      if (x === side - 1) seam = Math.max(seam, step)
      else inside = Math.max(inside, step)
    }
    expect(mean[0]).toBeCloseTo(0, 4)
    expect(mean[1]).toBeCloseTo(0, 4)
    expect(mean[2]).toBeCloseTo(1, 4)
    expect(seam).toBeLessThanOrEqual(inside)
  })
})
