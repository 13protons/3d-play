import { describe, expect, it } from 'vitest'
import { closestApproach, type EncounterBody } from '../orbital/encounter'

const EARTH_GM = 3.986004e14
const MOON_DISTANCE = 384_400_000
const MOON_SPEED = Math.sqrt(EARTH_GM / MOON_DISTANCE)
const r = 6_621_000
const transferA = (r + MOON_DISTANCE) / 2
const transferSpeed = Math.sqrt(EARTH_GM * (2 / r - 1 / transferA))
const transferTime = Math.PI * Math.sqrt(transferA ** 3 / EARTH_GM)

/** Moon placed `lead` radians ahead of where the craft starts (craft at +X, moving +Z). */
function system(lead: number, moonGm = 1): EncounterBody[] {
  return [
    { id: 'earth', gm: EARTH_GM, radius: 6_371_000, position: [0, 0, 0], velocity: [0, 0, 0] },
    {
      id: 'moon', gm: moonGm, radius: 1_737_000,
      position: [Math.cos(lead) * MOON_DISTANCE, 0, Math.sin(lead) * MOON_DISTANCE],
      velocity: [-Math.sin(lead) * MOON_SPEED, 0, Math.cos(lead) * MOON_SPEED],
    },
  ]
}
const intercept = Math.PI - (MOON_SPEED / MOON_DISTANCE) * transferTime
const craft = { position: [r, 0, 0] as [number, number, number], velocity: [0, 0, transferSpeed] as [number, number, number] }

describe('closestApproach', () => {
  it('finds a hit when the transfer is timed to meet the Moon', () => {
    const result = closestApproach({ bodies: system(intercept), parentId: 'earth', targetIds: ['moon'], craft, coastSeconds: 0, horizonSeconds: 10 * 86400 })
    expect(result?.bodyId).toBe('moon')
    expect(result!.altitude).toBeLessThan(0)
    expect(Math.abs(result!.seconds - transferTime)).toBeLessThan(6 * 3600)
  })

  it('reports a wide miss when the Moon is elsewhere', () => {
    const result = closestApproach({ bodies: system(intercept + 1), parentId: 'earth', targetIds: ['moon'], craft, coastSeconds: 0, horizonSeconds: transferTime })
    expect(result!.altitude).toBeGreaterThan(1e8)
  })

  it('moves the bodies forward to the burn before launching the craft', () => {
    const coastSeconds = 86400
    const lead = intercept - (MOON_SPEED / MOON_DISTANCE) * coastSeconds
    const result = closestApproach({ bodies: system(lead), parentId: 'earth', targetIds: ['moon'], craft, coastSeconds, horizonSeconds: 10 * 86400 })
    expect(result!.altitude).toBeLessThan(0)
  })

  it('covers the ground a long burn covers, not an instant kick', () => {
    // No gravity: speed gained and distance covered follow the rocket equation exactly.
    const burn = { direction: [1, 0, 0] as [number, number, number], seconds: 1000, thrust: 3000, massFlow: 0.9, mass: 1000 }
    const exhaust = burn.thrust / burn.massFlow
    const speed = exhaust * Math.log(10)
    const covered = exhaust * burn.seconds - exhaust * (100 / burn.massFlow) * Math.log(10)
    const bodies: EncounterBody[] = [
      { id: 'earth', gm: 0, radius: 1, position: [0, 0, 0], velocity: [0, 0, 0] },
      { id: 'moon', gm: 0, radius: 1_737_000, position: [50_000_000, 0, 0], velocity: [0, 0, 0] },
    ]
    const result = closestApproach({ bodies, parentId: 'earth', targetIds: ['moon'], craft: { position: [100, 0, 0], velocity: [0, 0, 0] }, burn, coastSeconds: 0, horizonSeconds: 86400 })
    const expected = (50_000_000 - 1_737_000 - 100 - covered) / speed
    expect(result!.altitude).toBeLessThanOrEqual(0)
    expect(Math.abs(result!.seconds - expected)).toBeLessThan(15)
  })

  it('returns null with nothing to meet', () => {
    expect(closestApproach({ bodies: system(0), parentId: 'earth', targetIds: [], craft, coastSeconds: 0, horizonSeconds: 1000 })).toBeNull()
  })
})
