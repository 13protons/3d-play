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

  describe('flyby', () => {
    const SOI = 66_100_000
    const MOON_GM = 4.9028e12
    const length = (v: number[]) => Math.hypot(v[0], v[1], v[2])
    const bodies = (lead: number) => system(lead, MOON_GM).map((body) => (body.id === 'moon' ? { ...body, soiRadius: SOI } : body))

    it('follows the craft from where it is, past the Moon, and on to a new orbit', () => {
      const result = closestApproach({ bodies: bodies(intercept + 0.2), parentId: 'earth', targetIds: ['moon'], craft, coastSeconds: 0, horizonSeconds: 10 * 86400 })!
      const { points, entry, exitSeconds, closest, meeting, after } = result.flyby!
      expect(result.altitude).toBeGreaterThan(0)
      expect(points[0]).toEqual(craft.position)
      expect(entry).toBeGreaterThan(0)
      expect(entry).toBeLessThan(points.length - 1)
      expect(exitSeconds!).toBeGreaterThan(result.seconds)
      expect(length(closest.position) - 1_737_000).toBeCloseTo(result.altitude, 0)
      expect(length(meeting) / MOON_DISTANCE).toBeCloseTo(1, 1)
      const energy = (state: { position: number[]; velocity: number[] }) => length(state.velocity) ** 2 / 2 - EARTH_GM / length(state.position)
      expect(Math.abs(energy(after!) / energy(craft) - 1)).toBeGreaterThan(0.1)
    })

    it('draws the path near Earth finely enough to look curved', () => {
      const { points } = closestApproach({ bodies: bodies(intercept + 0.2), parentId: 'earth', targetIds: ['moon'], craft, coastSeconds: 0, horizonSeconds: 10 * 86400 })!.flyby!
      const turn = Math.acos((points[0][0] * points[1][0] + points[0][2] * points[1][2]) / (length(points[0]) * length(points[1])))
      expect(turn).toBeLessThan(0.1)
    })

    it('ends an impact at the ground, with nothing after', () => {
      const { points, meeting, exitSeconds, after } = closestApproach({ bodies: bodies(intercept), parentId: 'earth', targetIds: ['moon'], craft, coastSeconds: 0, horizonSeconds: 10 * 86400 })!.flyby!
      const end = points[points.length - 1]
      // The Moon moves on during the last step, so allow that much.
      expect(Math.abs(length(end.map((value, k) => value - meeting[k])) - 1_737_000)).toBeLessThan(50_000)
      expect(exitSeconds).toBeNull()
      expect(after).toBeNull()
    })

    it('follows a craft already near the Moon until it leaves', () => {
      const result = closestApproach({
        bodies: bodies(0), parentId: 'moon', targetIds: ['moon'],
        craft: { position: [-40_000_000, 0, 5_000_000], velocity: [1000, 0, 0] },
        coastSeconds: 0, horizonSeconds: 30 * 86400,
      })!
      const { points, entry, exitSeconds } = result.flyby!
      expect(result.seconds).toBeGreaterThan(0)
      expect(entry).toBe(0)
      expect(length(points[points.length - 1]) / SOI).toBeCloseTo(1, 4)
      expect(exitSeconds!).toBeGreaterThan(result.seconds)
    })

    it('has none when the path stays outside the Moon’s pull', () => {
      const result = closestApproach({ bodies: bodies(intercept + 1), parentId: 'earth', targetIds: ['moon'], craft, coastSeconds: 0, horizonSeconds: transferTime })
      expect(result!.flyby).toBeUndefined()
    })
  })
})
