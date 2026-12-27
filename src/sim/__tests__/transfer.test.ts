import { describe, expect, it } from 'vitest'
import { applyManeuverDeltaV, stateAtAnomaly } from '../maneuverNode'
import { stateToElements } from '../orbital/kepler'
import { captureBurn, findTransfer, hohmannDeltaV } from '../orbital/transfer'

const PERIOD = 5400
const AIM = 300_000

/** A moon met head-on at `best`, missed by 40 km per second of error, out of reach below `needed` m/s. */
const moonAt = (best: number, needed: number) => (time: number, deltaV: number) => {
  const off = Math.abs(((time - best + PERIOD * 1.5) % PERIOD) - PERIOD / 2)
  return off * 40_000 - 1_737_000 + Math.max(0, needed - deltaV) * 500_000
}

it('gives the textbook speed change from low Earth orbit to the Moon', () => {
  expect(hohmannDeltaV(3.986e14, 6.621e6, 3.844e8)).toBeCloseTo(3120.6, 0)
})

describe('findTransfer', () => {
  const search = (best: number, needed: number) => {
    const passAltitude = moonAt(best, needed)
    const plan = findTransfer({ passAltitude, from: 1000, period: PERIOD, deltaV: 3100, aimAltitude: AIM })
    return { ...plan, altitude: passAltitude(plan.time, plan.deltaV), late: passAltitude(plan.time + 2, plan.deltaV) }
  }

  it('aims above the surface, on the side where burning late is safe', () => {
    const plan = search(3210, 3100)
    expect(plan.deltaV).toBe(3100)
    expect(Math.abs(plan.altitude - AIM)).toBeLessThan(10_000)
    expect(plan.late).toBeGreaterThan(plan.altitude)
  })

  it('adds speed when the first guess falls short', () => {
    const plan = search(3210, 3125)
    expect(plan.deltaV).toBeGreaterThan(3100)
    expect(Math.abs(plan.altitude - AIM)).toBeLessThan(10_000)
  })

  it('finds a window at either edge of the search', () => {
    for (const best of [1000, 1000 + PERIOD - 1]) expect(Math.abs(search(best, 3100).altitude - AIM)).toBeLessThan(10_000)
  })

  it('returns the closest pass when the moon is out of reach', () => {
    expect(search(3210, 9000).altitude).toBeGreaterThan(AIM)
  })
})

describe('captureBurn', () => {
  it('leaves a flyby in a circular orbit at its lowest point', () => {
    const mu = 4.9028e12
    const lowest = 2_037_000
    const flyby = stateToElements([lowest, 0, 0], [0, 0, 2_500], mu)
    // Known a little before the closest point, as a sampled path would give it.
    const near = stateAtAnomaly(flyby, -0.02)
    const burn = captureBurn(near, 1000, mu)
    expect(burn.time).toBeGreaterThan(1000)
    const atBurn = stateAtAnomaly(burn.elements, 0)
    const after = stateToElements(atBurn.position, applyManeuverDeltaV(atBurn, { prograde: burn.deltaV, normal: 0, radial: 0 }), mu)
    expect(burn.deltaV).toBeLessThan(0)
    expect(after.e).toBeLessThan(1e-6)
    expect(after.a).toBeCloseTo(lowest, -1)
  })
})
