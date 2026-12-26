import { describe, expect, it } from 'vitest'
import earth from '../../../public/data/bodies/earth/atmosphere.json'
import mars from '../../../public/data/bodies/mars/atmosphere.json'
import venus from '../../../public/data/bodies/venus/atmosphere.json'

const EARTH_RADIUS = 6_371_000

/** Fraction of sunlight (RGB) reaching sea level on Earth with the sun `zenithDeg` from overhead. */
function earthSunlight(zenithDeg: number): number[] {
  const mu = Math.cos((zenithDeg * Math.PI) / 180)
  const top = EARTH_RADIUS + earth.shellHeight
  const length = -EARTH_RADIUS * mu + Math.sqrt((EARTH_RADIUS * mu) ** 2 + top ** 2 - EARTH_RADIUS ** 2)
  const steps = 2000
  const tau = [0, 0, 0]
  for (let i = 0; i < steps; i++) {
    const t = (length * (i + 0.5)) / steps
    const h = Math.sqrt(EARTH_RADIUS ** 2 + t * t + 2 * EARTH_RADIUS * t * mu) - EARTH_RADIUS
    const layer = Math.max(0, 1 - Math.abs(h - earth.absorption.centerHeight) / earth.absorption.halfWidth)
    for (let c = 0; c < 3; c++) {
      tau[c] += (length / steps) * (
        earth.rayleigh.coefficients[c] * Math.exp(-h / earth.rayleigh.scaleHeight)
        + (earth.mie.scattering[c] + earth.mie.absorption[c]) * Math.exp(-h / earth.mie.scaleHeight)
        + earth.absorption.coefficients[c] * layer
      )
    }
  }
  return tau.map((x) => Math.exp(-x))
}

describe('planet atmosphere files', () => {
  it.each([['earth', earth], ['mars', mars], ['venus', venus]])('%s has usable numbers', (_, a) => {
    for (const rgb of [a.rayleigh.coefficients, a.mie.scattering, a.mie.absorption, a.mie.anisotropy]) {
      expect(rgb).toHaveLength(3)
      for (const v of rgb) expect(v).toBeGreaterThanOrEqual(0)
    }
    for (const g of a.mie.anisotropy) expect(g).toBeLessThan(1)
    for (const height of [a.shellHeight, a.rayleigh.scaleHeight, a.mie.scaleHeight]) expect(height).toBeGreaterThan(0)
  })

  it('leaves the overhead sun near white and the setting sun red on Earth', () => {
    for (const v of earthSunlight(0)) expect(v).toBeGreaterThan(0.6)
    const [red, , blue] = earthSunlight(90)
    expect(red).toBeGreaterThan(blue * 5)
  })
})
