import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { flightMoment } from '../flightMoment'
import { useTrajectoriesStore, type VehicleControlMeta } from '../trajectories'

type Vec = [number, number, number]
const RADIUS = 1_737_400
const GM = 4.9e12
const still = { p0: [0, 0, 0], p1: [0, 0, 0], v0: [0, 0, 0], v1: [0, 0, 0], t0: 0, t1: 100 }

/** A craft over an airless moon, seen halfway along a straight line. */
function moment(at: Vec, velocity: Vec, controls: Partial<VehicleControlMeta> = {}, airHeight?: number) {
  const along = (t: number) => at.map((x, i) => x + velocity[i] * t)
  useTrajectoriesStore.setState({
    // The player's craft need not be the first.
    vehicles: { other: { id: 'other', parentId: 'moon' }, craft: { id: 'craft', parentId: 'moon' } },
    playerVehicleId: 'craft',
    bodies: { moon: { id: 'moon', parentId: 'earth', radius: RADIUS, gm: GM, angularVelocity: 0, axialTilt: 0, airHeight } },
    curves: { moon: still, craft: { p0: along(-50), p1: along(50), v0: velocity, v1: velocity, t0: 0, t1: 100 } },
    vehicleControls: { craft: { surfaceState: 'flying', orientation: [0, 0, 0, 1], mass: 1000, currentThrust: 0, ...controls } },
    getSimTime: () => 50,
    warpRate: 1,
  } as unknown as Parameters<typeof useTrajectoriesStore.setState>[0])
  return flightMoment()!
}

const high: Vec = [RADIUS + 30_000, 0, 0]
const circular = Math.sqrt(GM / high[0])
const nose = (to: Vec) => new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(...to)).toArray()

describe('flightMoment', () => {
  it('counts an orbit that stays 20 km up, and not one that dips below', () => {
    expect(moment(high, [0, circular, 0]).orbiting).toBe(true)
    expect(moment(high, [0, circular - 5, 0]).orbiting).toBe(false)
  })

  it('counts no orbit that dips into the air, on any world that has some', () => {
    expect(moment(high, [0, circular, 0], {}, 31_000).orbiting).toBe(false)
    expect(moment(high, [0, circular, 0], {}, 29_000).orbiting).toBe(true)
    // Thin air leaves the 20 km in force.
    expect(moment(high, [0, circular - 5, 0], {}, 1000).orbiting).toBe(false)
  })

  it('sees an orbit coming only when the engine pushes toward it', () => {
    const burn = (to: Vec) => moment(high, [0, circular - 5, 0], { currentThrust: 2000, orientation: nose(to) as VehicleControlMeta['orientation'] })
    expect(burn([0, 1, 0])).toMatchObject({ orbiting: false, arriving: true, burning: true })
    expect(burn([0, -1, 0]).arriving).toBe(false)
    expect(moment(high, [0, circular - 5, 0]).arriving).toBe(false)
  })

  it('tells how long a fall takes, and that a climb is none', () => {
    const near: Vec = [RADIUS + 10_000, 0, 0]
    // From 100 m/s under 1.6 m/s2.
    expect(moment(near, [-100, 0, 0]).secondsToGround).toBeCloseTo(65.7, 0)
    expect(moment(near, [100, 0, 0]).secondsToGround).toBe(Infinity)
  })

  it('is away past ten radii', () => {
    expect(moment([RADIUS * 9, 0, 0], [0, 10, 0]).away).toBe(false)
    expect(moment([RADIUS * 12, 0, 0], [0, 10, 0]).away).toBe(true)
  })

  it('is on the ground while the ground still holds a craft with its engine on', () => {
    expect(moment([RADIUS, 0, 0], [0, 0, 0], { heldUp: true, currentThrust: 100 }).surface).toBe('landed')
    expect(moment(high, [0, 0, 0], { heldUp: false }).surface).toBe('flying')
  })
})
