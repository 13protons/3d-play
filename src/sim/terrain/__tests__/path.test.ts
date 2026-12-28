import { describe, it, expect } from 'vitest'
import { toBodyFixed } from '../bodyFrame'
import type { Vec3 } from '../cube'
import { predictPath } from '../path'

const GM = 4.9048695e12
const RADIUS = 1_737_400
const spin = { rotationPhase: 1.2, angularVelocity: 2.6617e-6, axialTilt: 6.68 }
const time = 1_000_000
const stopRadius = RADIUS - 9000

type Input = Parameters<typeof predictPath>[0]

const craft = (position: Vec3, velocity: Vec3, rest: Partial<Input> = {}): Input => ({
  position, velocity, acceleration: [0, 0, 0], gm: GM, spin, time, seconds: 20, steps: 64, stopRadius, ...rest,
})

/** Independent reference: leapfrog in millisecond steps. */
function reference({ position, velocity, acceleration }: Input, seconds: number): Vec3 {
  const p = [...position]
  const v = [...velocity]
  const n = Math.ceil(seconds / 0.001)
  const dt = seconds / n
  const kick = (half: number) => {
    const r = Math.hypot(...p)
    for (let i = 0; i < 3; i++) v[i] += half * (acceleration[i] - (GM * p[i]) / r ** 3)
  }
  for (let step = 0; step < n; step++) {
    kick(dt / 2)
    for (let i = 0; i < 3; i++) p[i] += v[i] * dt
    kick(dt / 2)
  }
  return p as Vec3
}

function error(input: Input, path = predictPath(input)): number {
  const { position, secondsAhead } = path[path.length - 1]
  const expected = toBodyFixed(reference(input, secondsAhead), spin, time + secondsAhead)
  return Math.hypot(...position.map((x, i) => x - expected[i]))
}

const orbitSpeed = Math.sqrt(GM / (RADIUS + 15_000))
const cases = {
  'fast fall': craft([RADIUS + 45_000, 0, 0], [-2500, 0, 30]),
  'low orbit pass': craft([0, 0, RADIUS + 15_000], [orbitSpeed, 0, 0]),
  'constant thrust': craft([0, RADIUS + 2000, 0], [100, -50, 20], { acceleration: [-3, 4, 1] }),
}

describe('predictPath', () => {
  it('predicts a fall to within 1 m after 20 s, and continues below the reference radius', () => {
    for (const [name, input] of Object.entries(cases)) {
      const path = predictPath(input)
      expect(path, name).toHaveLength(65)
      expect(path[64].secondsAhead, name).toBe(20)
      expect(error(input, path), name).toBeLessThan(1)
    }
    const radii = predictPath({ ...cases['fast fall'], seconds: 30 }).map((p) => Math.hypot(...p.position))
    expect(radii.some((r) => r < RADIUS && r > stopRadius)).toBe(true)
    // Ends with the first point at or below the lowest ground, not above it.
    expect(radii.at(-1)).toBeLessThanOrEqual(stopRadius)
    expect(radii.at(-2)).toBeGreaterThan(stopRadius)
  })

  it('stays accurate over the long steps warp uses', () => {
    for (const seconds of [30, 300, 3000]) {
      expect(error({ ...cases['low orbit pass'], seconds }), `${seconds} s`).toBeLessThan(1)
    }
  })

  it('follows a climb out from below the lowest ground, and stops at once on a fall there', () => {
    const below: Vec3 = [stopRadius - 1, 0, 0]
    expect(predictPath(craft(below, [100, 0, 0]))).toHaveLength(65)
    expect(predictPath(craft(below, [-100, 0, 0]))).toHaveLength(2)
  })
})
