import { beforeEach, describe, expect, it, vi } from 'vitest'
import { JPL_FULL_SOLAR_SYSTEM_INITIAL } from '../../sim/__fixtures__/jpl-full-solar-system'
import type { TrajectoryCurve } from '../../sim/types'
import { closestApproach, type EncounterBody } from '../../sim/orbital/encounter'
import { useManeuverStore } from '../maneuver'
import { useTrajectoriesStore, type BodyMeta } from '../trajectories'
import { plannedEncounter, planTransfer } from '../transferPlan'

vi.mock('../../sim/orbital/encounter', async (original) => {
  const actual = await original<typeof import('../../sim/orbital/encounter')>()
  return { ...actual, closestApproach: vi.fn(actual.closestApproach) }
})

const manifests = import.meta.glob<{
  id: string
  parentId: string | null
  physics: { gm: number; radius: number; soiRadius?: number }
}>('../../../public/data/bodies/*/manifest.json', { eager: true, import: 'default' })

const EARTH_ORBIT_RADIUS = 6_671_000

describe('planTransfer in the full solar system', () => {
  let everyBody: EncounterBody[]

  beforeEach(() => {
    vi.mocked(closestApproach).mockClear()
    useManeuverStore.getState().reset()
    const physics = Object.fromEntries(Object.values(manifests).map((def) => [def.id, def]))
    everyBody = JPL_FULL_SOLAR_SYSTEM_INITIAL.map(({ id, position, velocity }) => {
      const { gm, radius, soiRadius } = physics[id].physics
      return { id, gm, radius, soiRadius, position, velocity }
    })
    const [earth, moon] = ['earth', 'moon'].map((id) => everyBody.find((body) => body.id === id)!)
    // A circular orbit starting under the Moon, in the plane the Moon moves in.
    const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v))
    const out = unit(moon.position.map((x, k) => x - earth.position[k]))
    const drift = moon.velocity.map((x, k) => x - earth.velocity[k])
    const climb = drift.reduce((sum, x, k) => sum + x * out[k], 0)
    const along = unit(drift.map((x, k) => x - climb * out[k]))
    const speed = Math.sqrt(earth.gm / EARTH_ORBIT_RADIUS)
    const craft = {
      id: 'craft',
      position: earth.position.map((x, k) => x + EARTH_ORBIT_RADIUS * out[k]),
      velocity: earth.velocity.map((x, k) => x + speed * along[k]),
    }
    const curves = [...everyBody, craft].map(({ id, position, velocity }): TrajectoryCurve => ({
      id,
      parentId: 'sun',
      t0: 0,
      t1: 1,
      p0: position as [number, number, number],
      v0: velocity as [number, number, number],
      p1: position.map((x, k) => x + velocity[k]) as [number, number, number],
      v1: velocity as [number, number, number],
    }))
    const store = useTrajectoriesStore.getState()
    store.reset()
    store.setPaused(true)
    store.setBodies(everyBody.map(({ id, gm, radius, soiRadius }) =>
      ({ id, name: id, parentId: physics[id].parentId, gm, radius, soiRadius }) as BodyMeta))
    store.setVehicles([{ id: 'craft', name: 'Craft', parentId: 'earth', mesh: '' }])
    store.setVehicleControl('craft', {
      throttle: 0, orientation: [0, 0, 0, 1], angularVelocity: [0, 0, 0], attitudeTargetKind: 'manual',
      surfaceState: 'flying', mass: 33_000, maxThrust: 400_000, isp: 350,
    })
    store.updateCurves(curves, 0)
  })

  it('simulates only the bodies that shape the trip', () => {
    planTransfer('craft')
    for (const [{ bodies }] of vi.mocked(closestApproach).mock.calls) {
      expect(bodies.map((body) => body.id).sort()).toEqual(['earth', 'moon', 'sun'])
    }
  })

  it('finds a pass that holds with every body pulling', () => {
    planTransfer('craft')
    const shown = plannedEncounter(useManeuverStore.getState().nodes.craft)!
    const [args] = vi.mocked(closestApproach).mock.lastCall!
    const full = closestApproach({ ...args, bodies: everyBody })!
    expect(shown).toMatchObject({ bodyId: 'moon' })
    expect(shown.altitude / 1000).toBeCloseTo(300, -1)
    expect(Math.abs(full.altitude - shown.altitude)).toBeLessThan(1000)
    expect(Math.abs(full.seconds - shown.seconds)).toBeLessThan(10)
  })
})
