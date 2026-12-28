import { describe, expect, it } from 'vitest'
import moonManifest from '../../../public/data/bodies/moon/manifest.json'
import moonLanding from '../../../public/data/scenarios/moon-landing.json'
import moonOrbit from '../../../public/data/scenarios/moon-orbit.json'
import { toAbsolute } from '../../sim/coordinates'
import type { SectorPosition } from '../../sim/types'

const relative = (a: number[], b: number[]) => a.map((value, i) => value - b[i])
const dot = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0)
const absolute = (position: unknown) => toAbsolute(position as SectorPosition)

describe('Moon orbit mission', () => {
  const { sun, moon } = moonOrbit.bodies
  const [craft] = moonOrbit.vehicles
  const r = relative(absolute(craft.position), absolute(moon.position))
  const v = relative(craft.velocity, moon.velocity)

  it('starts 100 km up in a circular orbit about -Y, on the sunlit side', () => {
    expect(craft.parentId).toBe('moon')
    expect(Math.hypot(...r)).toBeCloseTo(1_837_000, 3)
    expect(Math.abs(Math.hypot(...v) - Math.sqrt(moonManifest.physics.gm / 1_837_000))).toBeLessThan(1)
    expect(dot(r, v)).toBeCloseTo(0, 3)
    // y component of r x v
    expect((r[2] * v[0] - r[0] * v[2]) / (Math.hypot(...r) * Math.hypot(...v))).toBeCloseTo(-1, 6)
    expect(dot(r, relative(absolute(sun.position), absolute(moon.position)))).toBeGreaterThan(0)
  })

  it('flies the landing mission: same bodies, craft and goal', () => {
    const { parentId: _parent, position: _position, velocity: _velocity, ...lander } = moonLanding.vehicles[0]
    expect(moonOrbit.bodies).toEqual(moonLanding.bodies)
    expect(craft).toMatchObject(lander)
    expect(moonOrbit.mission).toEqual(moonLanding.mission)
  })
})
