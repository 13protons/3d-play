import { describe, expect, it } from 'vitest'
import {
  PART_ENV_MAP_SHADOW_FLOOR,
  VEHICLE_SUN_LIGHT_MAX_INTENSITY,
  distantBodyApparentScale,
  isSunOccluded,
  partEnvMapIntensityForSunlight,
  projectDistantSphere,
  sunCoverageFraction,
  vehicleSceneSunLightIntensity,
  vehicleSceneSunLightPosition,
} from '../lighting'

describe('isSunOccluded', () => {
  it('returns true when a body intersects the vehicle-to-sun line segment', () => {
    const occluded = isSunOccluded(
      [0, 0, 0],
      [10, 0, 0],
      [{ id: 'earth', position: [5, 0, 0], radius: 1 }],
    )

    expect(occluded).toBe(true)
  })

  it('returns false when a body is near but clear of the vehicle-to-sun line', () => {
    const occluded = isSunOccluded(
      [0, 0, 0],
      [10, 0, 0],
      [{ id: 'earth', position: [5, 2, 0], radius: 1 }],
    )

    expect(occluded).toBe(false)
  })

  it('ignores bodies behind the vehicle or beyond the sun', () => {
    const occluded = isSunOccluded(
      [0, 0, 0],
      [10, 0, 0],
      [
        { id: 'behind', position: [-1, 0, 0], radius: 2 },
        { id: 'beyond', position: [12, 0, 0], radius: 2 },
      ],
    )

    expect(occluded).toBe(false)
  })
})

describe('projectDistantSphere', () => {
  it('projects a distant body to a fixed render distance', () => {
    const projected = projectDistantSphere([0, 0, 0], [1000, 0, 0], 10, 100)

    expect(projected.position).toEqual([100, 0, 0])
  })

  it('preserves angular radius at the projected distance', () => {
    const projected = projectDistantSphere([0, 0, 0], [1000, 0, 0], 10, 100)

    expect(projected.radius).toBeCloseTo(1)
  })
})

describe('vehicleSceneSunLightPosition', () => {
  it('uses the real observer-to-sun direction for vehicle scene lighting', () => {
    const position = vehicleSceneSunLightPosition(
      [10, 0, 0],
      [10, 100, 0],
      50,
    )

    expect(position).toEqual([0, 50, 0])
  })

  it('keeps global sunlight enabled even when the sun proxy is occluded from the vehicle', () => {
    const position = vehicleSceneSunLightPosition(
      [0, 0, 0],
      [100, 0, 0],
      50,
    )
    const proxyOccluded = isSunOccluded(
      [0, 0, 0],
      [100, 0, 0],
      [{ id: 'earth', position: [10, 0, 0], radius: 2 }],
    )

    expect(proxyOccluded).toBe(true)
    expect(position).toEqual([50, 0, 0])
    // Fully covered sun contributes nothing (only the ambient earthshine
    // stand-in lights the craft); partial coverage dims proportionally.
    expect(vehicleSceneSunLightIntensity(1)).toBe(0)
    expect(vehicleSceneSunLightIntensity(0)).toBe(2)
    expect(vehicleSceneSunLightIntensity(0.5)).toBe(1)
  })
})

describe('distantBodyApparentScale', () => {
  const MAX = 2.5

  it('keeps a body you are at (landed / low orbit) at true size', () => {
    // Earth from LEO: distance ≈ 1.05 radii.
    expect(distantBodyApparentScale(6.7e6, 6.371e6, MAX)).toBe(1)
  })

  it('fully exaggerates far bodies — and by the SAME factor for sun and moon', () => {
    // Moon from Earth (d/r ≈ 221) and Sun from Earth (d/r ≈ 215) both hit the
    // cap, so a body that geometrically covers the sun still covers it drawn.
    expect(distantBodyApparentScale(3.844e8, 1.737e6, MAX)).toBe(MAX)
    expect(distantBodyApparentScale(1.496e11, 6.96e8, MAX)).toBe(MAX)
  })

  it('ramps smoothly through the approach', () => {
    const mid = distantBodyApparentScale(30 * 1.737e6, 1.737e6, MAX)
    expect(mid).toBeGreaterThan(1)
    expect(mid).toBeLessThan(MAX)
  })

  it('is safe for degenerate radii', () => {
    expect(distantBodyApparentScale(1e9, 0, MAX)).toBe(1)
  })
})

describe('sunCoverageFraction', () => {
  // Sun ahead at 100 units with radius 1 → angular radius ~0.01 rad.
  const observer: [number, number, number] = [0, 0, 0]
  const sun: [number, number, number] = [100, 0, 0]
  const sunRadius = 1

  it('is 0 with no occluders or with one far off the sun line', () => {
    expect(sunCoverageFraction(observer, sun, sunRadius, [])).toBe(0)
    expect(
      sunCoverageFraction(observer, sun, sunRadius, [
        { id: 'moon', position: [0, 50, 0], radius: 1 },
      ]),
    ).toBe(0)
  })

  it('puts a craft in low orbit in shadow as soon as the planet hides the sun', () => {
    // 250 km up, Earth hides everything within asin(6371/6621) = 74 degrees of straight down.
    const earth = { id: 'earth', position: [0, 0, 0] as [number, number, number], radius: 6_371_000 }
    const coverageAt = (degreesPastNoon: number) => {
      const angle = (degreesPastNoon * Math.PI) / 180
      return sunCoverageFraction(
        [6_621_000 * Math.cos(angle), 0, 6_621_000 * Math.sin(angle)],
        [1.496e11, 0, 0],
        6.96e8,
        [earth],
      )
    }
    expect(coverageAt(105)).toBe(0)
    expect(coverageAt(107)).toBe(1)
  })

  it('is 1 during totality (larger occluder centred on the sun)', () => {
    // Occluder at 10 units, radius 0.2 → angular 0.02, twice the sun's 0.01.
    expect(
      sunCoverageFraction(observer, sun, sunRadius, [
        { id: 'moon', position: [10, 0, 0], radius: 0.2 },
      ]),
    ).toBe(1)
  })

  it('caps annular coverage at the area ratio', () => {
    // Smaller occluder centred on the sun: angular 0.005 vs sun 0.01 → 25%.
    const coverage = sunCoverageFraction(observer, sun, sunRadius, [
      { id: 'moon', position: [10, 0, 0], radius: 0.05 },
    ])
    expect(coverage).toBeCloseTo(0.25, 5)
  })

  it('reports a partial fraction for offset discs', () => {
    // Equal angular sizes, centres one radius (0.01 rad) apart → ~39% overlap.
    const coverage = sunCoverageFraction(observer, sun, sunRadius, [
      { id: 'moon', position: [10, 0.1, 0], radius: 0.1 },
    ])
    expect(coverage).toBeGreaterThan(0.3)
    expect(coverage).toBeLessThan(0.5)
  })

  it('ignores occluders behind the sun', () => {
    expect(
      sunCoverageFraction(observer, sun, sunRadius, [
        { id: 'planet', position: [200, 0, 0], radius: 4 },
      ]),
    ).toBe(0)
  })
})

describe('partEnvMapIntensityForSunlight', () => {
  const base = 1.2

  it('reflects at full strength in open sun', () => {
    expect(partEnvMapIntensityForSunlight(base, 1)).toBeCloseTo(base, 10)
  })

  it('does not leave the craft fully lit at totality', () => {
    // The bug: a static environment map knows nothing about the sun, so the
    // craft kept reflecting at full strength inside the planet's shadow.
    const eclipsed = partEnvMapIntensityForSunlight(base, 0)
    expect(eclipsed).toBeLessThan(base * 0.2)
    // ...but not to nothing: the planet below still bounces light up at it, and
    // zero would make the craft vanish rather than read as shadowed.
    expect(eclipsed).toBeGreaterThan(0)
    expect(eclipsed).toBeCloseTo(base * PART_ENV_MAP_SHADOW_FLOOR, 10)
  })

  it('rises monotonically out of shadow', () => {
    const steps = [0, 0.25, 0.5, 0.75, 1].map((lit) =>
      partEnvMapIntensityForSunlight(base, lit),
    )
    for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeGreaterThan(steps[i - 1])
  })

  it('clamps a sunlit fraction outside 0..1', () => {
    expect(partEnvMapIntensityForSunlight(base, 1.5)).toBeCloseTo(base, 10)
    expect(partEnvMapIntensityForSunlight(base, -0.5)).toBeCloseTo(
      base * PART_ENV_MAP_SHADOW_FLOOR,
      10,
    )
  })

  it('tracks the sun light, so both reach full brightness together', () => {
    // Callers derive the sunlit fraction from the eased light intensity; an
    // unlit sun must map to the floor and a full sun to the base.
    const lit = vehicleSceneSunLightIntensity(0) / VEHICLE_SUN_LIGHT_MAX_INTENSITY
    const dark = vehicleSceneSunLightIntensity(1) / VEHICLE_SUN_LIGHT_MAX_INTENSITY
    expect(partEnvMapIntensityForSunlight(base, lit)).toBeCloseTo(base, 10)
    expect(partEnvMapIntensityForSunlight(base, dark)).toBeCloseTo(
      base * PART_ENV_MAP_SHADOW_FLOOR,
      10,
    )
  })
})
