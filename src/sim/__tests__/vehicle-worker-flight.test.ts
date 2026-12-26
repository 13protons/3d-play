import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TrajectoryCurve, VehicleWorkerInbound, VehicleWorkerOutbound } from '../types'

type Vec3 = [number, number, number]
type Controls = Extract<VehicleWorkerOutbound, { type: 'vehicle-controls' }>
type Trajectories = Extract<VehicleWorkerOutbound, { type: 'vehicle-trajectories' }>

const MOON_X = 384_400_000
const MOON_RADIUS = 1_737_000
const MOON_GM = 4.902800066e12

let posted: VehicleWorkerOutbound[] = []

function send(message: VehicleWorkerInbound): void {
  const handler = globalThis.onmessage as unknown as (event: { data: VehicleWorkerInbound }) => void
  handler({ data: message })
}

function still(id: string, position: Vec3): TrajectoryCurve {
  return { id, parentId: '', p0: position, v0: [0, 0, 0], t0: 0, p1: position, v1: [0, 0, 0], t1: 0 }
}

const bodyCurves = [still('earth', [0, 0, 0]), still('moon', [MOON_X, 0, 0])]

function launch(parentId: string, position: Vec3, velocity: Vec3, moonGm = MOON_GM): void {
  send({
    type: 'init',
    vehicle: { id: 'craft', parentId, position: { sector: [0, 0, 0], local: position }, velocity },
    bodyCurves,
    bodyGMs: [['earth', moonGm === 0 ? 0 : 3.986e14], ['moon', moonGm]],
    bodySurfaces: [['earth', 6_371_000, 7.29e-5, 0], ['moon', MOON_RADIUS, 0, 0]],
    bodySois: [['earth', 929_000_000], ['moon', 66_100_000]],
    resources: { dryMass: 1000, fuelMass: 9000, mass: 10_000 },
    engine: { maxThrust: 600_000, isp: 340 },
    attitude: { momentOfInertia: [8000, 8000, 3000], reactionWheelTorque: [4000, 4000, 2000] },
  })
}

function fly(seconds: number, step: number, burn?: { direction: Vec3; remaining: number }): void {
  for (let t = step; t <= seconds + 1e-9; t += step) {
    send({ type: 'advance', targetTime: t, bodyCurves, burn })
  }
}

const lastControls = () => posted.filter((m): m is Controls => m.type === 'vehicle-controls').at(-1)!
const trajectories = () => posted.filter((m): m is Trajectories => m.type === 'vehicle-trajectories')

beforeEach(async () => {
  posted = []
  vi.resetModules()
  vi.stubGlobal('onmessage', null)
  vi.stubGlobal('postMessage', (message: VehicleWorkerOutbound) => posted.push(message))
  await import('../vehicle/worker')
})

describe('vehicle worker reference body', () => {
  it('hands over to the Moon and crashes into it instead of flying through', () => {
    launch('earth', [MOON_X - MOON_RADIUS - 100_000, 0, 0], [1000, 0, 0])
    fly(200, 0.5)
    expect(lastControls().parentId).toBe('moon')
    expect(lastControls().surfaceState).toBe('crashed')
  })

  it('stays with the planet outside the Moon sphere of influence', () => {
    launch('earth', [20_000_000, 0, 0], [0, 0, 4000])
    fly(5, 0.5)
    expect(lastControls().parentId).toBe('earth')
  })
})

describe('vehicle worker touchdown', () => {
  it('treats a fast sideways touchdown as a crash', () => {
    launch('moon', [MOON_X - MOON_RADIUS - 5, 0, 0], [2, 0, 500])
    fly(10, 0.1)
    expect(lastControls().surfaceState).toBe('crashed')
  })

  it('accepts a slow touchdown', () => {
    launch('moon', [MOON_X - MOON_RADIUS - 5, 0, 0], [2, 0, 1])
    fly(10, 0.1)
    expect(lastControls().surfaceState).toBe('landed')
  })
})

describe('vehicle worker planned burn', () => {
  it('delivers exactly the planned speed change, then cuts the engine', () => {
    // Zero gravity, so every change in velocity is the engine's. Init points the nose along -X here.
    launch('earth', [-20_000_000, 0, 0], [0, 0, 0], 0)
    send({ type: 'set-throttle', value: 1 })
    let remaining = 100
    for (let i = 1; i <= 120 && remaining > 0; i++) {
      send({ type: 'advance', targetTime: i / 60, bodyCurves, burn: { direction: [-1, 0, 0], remaining } })
      remaining -= trajectories().at(-1)!.burnDeltaV ?? 0
    }
    expect(remaining).toBeCloseTo(0, 6)
    expect(lastControls().throttle).toBe(0)
    expect(trajectories().at(-1)!.curves[0].v1[0]).toBeCloseTo(-100, 1)
  })
})
