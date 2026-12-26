import { describe, it, expect } from 'vitest'
import { nBodyDerivatives, nBodyDerivativesFromGMs, pointMassDerivatives } from '../integrator/derivatives'
import { G } from '../constants'
import type { TrajectoryCurve } from '../types'

describe('nBodyDerivatives', () => {
  it('computes correct acceleration for two-body system', () => {
    const masses = [5.972e24, 1.989e30] // Earth, Sun
    const deriv = nBodyDerivatives(masses)

    // Earth at (1.5e11, 0, 0), Sun at origin. Both at rest.
    const y = new Float64Array([
      1.496e11, 0, 0, 0, 0, 0,  // Earth: pos + vel
      0, 0, 0, 0, 0, 0,          // Sun: pos + vel
    ])
    const dydt = new Float64Array(12)
    deriv(0, y, dydt)

    // Earth velocity derivatives = Earth velocity (from state)
    expect(dydt[0]).toBe(0) // dx/dt = vx = 0
    // Earth acceleration: toward Sun (negative x)
    expect(dydt[3]).toBeLessThan(0)
    const expectedAcc = G * 1.989e30 / (1.496e11) ** 2
    expect(Math.abs(dydt[3])).toBeCloseTo(expectedAcc, 5)

    // Newton's third law: Sun acceleration should be equal and opposite (scaled by mass ratio)
    const expectedSunAcc = G * 5.972e24 / (1.496e11) ** 2
    expect(dydt[9]).toBeGreaterThan(0) // Sun accelerates toward Earth (+x)
    expect(Math.abs(dydt[9])).toBeCloseTo(expectedSunAcc, 5)
  })

  it('computes acceleration directly from GM values', () => {
    const earthGM = 398600.435436e9
    const sunGM = 1.3271244004193939e20
    const deriv = nBodyDerivativesFromGMs([earthGM, sunGM])

    const y = new Float64Array([
      1.496e11, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0,
    ])
    const dydt = new Float64Array(12)
    deriv(0, y, dydt)

    expect(Math.abs(dydt[3])).toBeCloseTo(sunGM / (1.496e11) ** 2, 5)
    expect(Math.abs(dydt[9])).toBeCloseTo(earthGM / (1.496e11) ** 2, 5)
  })
})

describe('pointMassDerivatives', () => {
  it('computes gravity from body curves at interpolated time', () => {
    // A body at x=0 with zero velocity (stationary)
    const bodyCurves: TrajectoryCurve[] = [{
      id: 'earth', parentId: '',
      p0: [0, 0, 0], v0: [0, 0, 0], t0: 0,
      p1: [0, 0, 0], v1: [0, 0, 0], t1: 100,
    }]
    const masses = new Map([['earth', G * 5.972e24]])
    const deriv = pointMassDerivatives(bodyCurves, masses)

    // Vehicle at (6.771e6, 0, 0)
    const y = new Float64Array([6_771_000, 0, 0, 0, 0, 7670])
    const dydt = new Float64Array(6)
    deriv(0, y, dydt)

    // Velocity derivatives = velocity
    expect(dydt[0]).toBe(0)
    expect(dydt[2]).toBe(7670)
    // Acceleration toward Earth (negative x)
    expect(dydt[3]).toBeLessThan(0)
    const expectedAcc = G * 5.972e24 / 6_771_000 ** 2
    expect(Math.abs(dydt[3])).toBeCloseTo(expectedAcc, 5)
  })

  it('interpolates body position from curves at mid-time', () => {
    // Body moving from (0,0,0) to (1000,0,0) over 10 seconds
    const bodyCurves: TrajectoryCurve[] = [{
      id: 'mover', parentId: '',
      p0: [0, 0, 0], v0: [100, 0, 0], t0: 0,
      p1: [1000, 0, 0], v1: [100, 0, 0], t1: 10,
    }]
    const masses = new Map([['mover', G * 1e24]])
    const deriv = pointMassDerivatives(bodyCurves, masses)

    // Vehicle far away at (1e9, 0, 0), evaluate at t=5
    // Body should be at approximately (500, 0, 0) at t=5
    const y = new Float64Array([1e9, 0, 0, 0, 0, 0])
    const dydt = new Float64Array(6)
    deriv(5, y, dydt)

    // Acceleration should point in -x direction (toward body at ~500)
    expect(dydt[3]).toBeLessThan(0)
  })

  it('handles zero-length body curves without producing NaN', () => {
    // The orbital/vehicle workers emit zero-length curves (t0 === t1) on init and
    // when targetTime <= simTime. A naive (t - t0)/(t1 - t0) divides by zero → NaN,
    // which then propagates into the integrator and stalls it. The guard must use
    // the curve's p1 instead.
    const bodyCurves: TrajectoryCurve[] = [{
      id: 'earth', parentId: '',
      p0: [0, 0, 0], v0: [0, 0, 0], t0: 5,
      p1: [0, 0, 0], v1: [0, 0, 0], t1: 5, // zero duration
    }]
    const masses = new Map([['earth', G * 5.972e24]])
    const deriv = pointMassDerivatives(bodyCurves, masses)

    const y = new Float64Array([6_771_000, 0, 0, 0, 0, 7670])
    const dydt = new Float64Array(6)
    deriv(5, y, dydt)

    expect(dydt.every(Number.isFinite)).toBe(true)
    // Gravity still resolves from the curve's p1 (body at origin) → pulls toward -x.
    const expectedAcc = G * 5.972e24 / 6_771_000 ** 2
    expect(Math.abs(dydt[3])).toBeCloseTo(expectedAcc, 5)
  })

  describe('interior gravity (shell theorem)', () => {
    const EARTH_GM = 3.98600435436e14
    const EARTH_R = 6_371_000
    const curves: TrajectoryCurve[] = [{
      id: 'earth', parentId: '',
      p0: [0, 0, 0], v0: [0, 0, 0], t0: 0,
      p1: [0, 0, 0], v1: [0, 0, 0], t1: 1e9,
    }]
    const gms = new Map([['earth', EARTH_GM]])
    const radii = new Map([['earth', EARTH_R]])

    /** Acceleration magnitude at radial distance r on the +x axis. */
    function accelAt(r: number, bodyRadii?: Map<string, number>): number {
      const deriv = pointMassDerivatives(curves, gms, bodyRadii)
      const y = new Float64Array([r, 0, 0, 0, 0, 0])
      const dydt = new Float64Array(6)
      deriv(0, y, dydt)
      return Math.hypot(dydt[3], dydt[4], dydt[5])
    }

    const surfaceAccel = EARTH_GM / (EARTH_R * EARTH_R)

    it('matches point-mass gravity at and above the surface', () => {
      expect(accelAt(EARTH_R, radii)).toBeCloseTo(surfaceAccel, 6)
      expect(accelAt(EARTH_R + 400_000, radii)).toBeCloseTo(EARTH_GM / (EARTH_R + 400_000) ** 2, 6)
    })

    it('falls linearly to zero toward the centre instead of diverging as 1/r²', () => {
      // a = GM·r/R³ inside a uniform body: half the radius → half the surface gravity.
      expect(accelAt(EARTH_R / 2, radii)).toBeCloseTo(surfaceAccel / 2, 6)
      expect(accelAt(EARTH_R / 4, radii)).toBeCloseTo(surfaceAccel / 4, 6)
      // Monotonically decreasing all the way down — never a spike.
      let previous = surfaceAccel
      for (const fraction of [0.8, 0.5, 0.2, 0.05, 1e-3, 1e-6]) {
        const a = accelAt(EARTH_R * fraction, radii)
        expect(a).toBeLessThan(previous)
        previous = a
      }
      // r → 0 approaches zero, not infinity.
      expect(accelAt(1, radii)).toBeLessThan(1e-5)
      expect(accelAt(1, radii)).toBeGreaterThan(0)
    })

    it('is continuous across the surface', () => {
      const inside = accelAt(EARTH_R - 1, radii)
      const outside = accelAt(EARTH_R + 1, radii)
      expect(inside).toBeCloseTo(surfaceAccel, 5)
      expect(outside).toBeCloseTo(surfaceAccel, 5)
      expect(Math.abs(inside - outside)).toBeLessThan(1e-5)
    })

    it('does not build up escape velocity deep inside the body', () => {
      // The reported bug: the craft reached ~800 m from Earth's centre and was ejected at
      // ~1000 km/s — which is exactly sqrt(2·GM/r) there, i.e. the right answer for a wrong
      // model. Point-mass gravity there is 6.2e8 m/s² (~6e7 g); the true interior field is
      // GM·800/R³ = 1.2e-3 m/s², eleven orders of magnitude smaller and utterly harmless.
      expect(EARTH_GM / 800 ** 2).toBeGreaterThan(6e8) // the old runaway value, for contrast
      expect(accelAt(800, radii)).toBeCloseTo(EARTH_GM * 800 / EARTH_R ** 3, 9)
      expect(accelAt(800, radii)).toBeLessThan(surfaceAccel / 1000)
    })

    it('falls back to pure point-mass gravity when no radius is known', () => {
      // Bodies with no radius entry must behave exactly as before — nothing silently changes.
      expect(accelAt(EARTH_R / 2)).toBeCloseTo(EARTH_GM / (EARTH_R / 2) ** 2, 6)
      expect(accelAt(EARTH_R / 2, new Map())).toBeCloseTo(EARTH_GM / (EARTH_R / 2) ** 2, 6)
      // Including the legacy r < 1 m cutoff.
      expect(accelAt(0.5)).toBe(0)
    })

    it('produces no NaN or Infinity at the exact centre', () => {
      const deriv = pointMassDerivatives(curves, gms, radii)
      const y = new Float64Array([0, 0, 0, 0, 0, 0])
      const dydt = new Float64Array(6)
      deriv(0, y, dydt)
      expect(dydt.every(Number.isFinite)).toBe(true)
      expect(Math.hypot(dydt[3], dydt[4], dydt[5])).toBe(0)
    })
  })

  it('silently skips curves with no matching GM entry', () => {
    const bodyCurves: TrajectoryCurve[] = [{
      id: 'unknown-body', parentId: '',
      p0: [0, 0, 0], v0: [0, 0, 0], t0: 0,
      p1: [0, 0, 0], v1: [0, 0, 0], t1: 100,
    }]
    // No matching entry in the GM map
    const masses = new Map<string, number>()
    const deriv = pointMassDerivatives(bodyCurves, masses)

    const y = new Float64Array([6_771_000, 0, 0, 0, 0, 7670])
    const dydt = new Float64Array(6)
    deriv(0, y, dydt)

    // No gravity — only velocity derivatives
    expect(dydt[0]).toBe(0)
    expect(dydt[2]).toBe(7670)
    expect(dydt[3]).toBe(0)
    expect(dydt[4]).toBe(0)
    expect(dydt[5]).toBe(0)
  })
})
