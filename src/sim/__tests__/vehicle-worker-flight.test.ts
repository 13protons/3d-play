import { beforeEach, describe, expect, it, vi } from 'vitest'
import moonLanding from '../../../public/data/scenarios/moon-landing.json'
import { evaluateCurve } from '../curves'
import type { PartDefinition } from '../vehicle/parts'
import type { PartInstance, TrajectoryCurve, VehicleAero, VehicleWorkerInbound, VehicleWorkerOutbound } from '../types'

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
    bodyCurves,
    bodyGMs: [['earth', moonGm === 0 ? 0 : 3.986e14], ['moon', moonGm]],
    bodySurfaces: [['earth', 6_371_000, 7.29e-5, 0], ['moon', MOON_RADIUS, 0, 0]],
    bodySois: [['earth', 929_000_000], ['moon', 66_100_000]],
    vehicles: [{
      id: 'craft', parentId, position: { sector: [0, 0, 0], local: position }, velocity,
      resources: { dryMass: 1000, fuelMass: 9000, mass: 10_000 },
      engine: { maxThrust: 600_000, isp: 340 },
      attitude: { momentOfInertia: [8000, 8000, 3000], reactionWheelTorque: [4000, 4000, 2000] },
    }],
  })
}

function fly(seconds: number, step: number, burn?: { direction: Vec3; remaining: number }): void {
  for (let t = step; t <= seconds + 1e-9; t += step) {
    send({ type: 'advance', targetTime: t, bodyCurves, burns: burn && { craft: burn } })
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

describe('vehicle worker time warp', () => {
  // 100,000x covers about a third of a low orbit per frame.
  it('keeps a low orbit instead of cutting through the planet between frames', () => {
    launch('earth', [6_371_000 + 150_000, 0, 0], [0, 0, 7830])
    fly(17_000, 1700)
    expect(lastControls().surfaceState).toBe('flying')
  })

  it('still crashes a falling craft', () => {
    launch('earth', [6_371_000 + 150_000, 0, 0], [0, 0, 6000])
    fly(1700, 1700)
    expect(lastControls().surfaceState).toBe('crashed')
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

describe('vehicle worker curves, read late', () => {
  const lastCurve = () => trajectories().at(-1)!.curves[0]
  const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  /** Where a craft at rest on the Earth, which only turns here, is some seconds later. */
  const onEarth = ([x, y, z]: Vec3, seconds: number): Vec3 => {
    const [cos, sin] = [Math.cos(7.29e-5 * seconds), Math.sin(7.29e-5 * seconds)]
    return [x * cos + z * sin, y, z * cos - x * sin]
  }

  it.each([[1, 3, 'landed'], [10, 3, 'landed'], [1, 2500, 'crashed'], [10, 2500, 'crashed']] as const)(
    'keep a craft in its place on a smooth body at %ix after coming down at %i m/s', (warp, rate, state) => {
      const step = warp / 60
      launch('earth', [6_371_000 + 3.5 * step * rate, 0, 0], [-rate, 0, -7.29e-5 * 6_371_000])
      if (warp > 1) send({ type: 'set-warp', rate: warp })
      while (lastControls().surfaceState === 'flying') send({ type: 'advance', targetTime: lastCurve().t1 + step, bodyCurves })
      expect(lastControls().surfaceState).toBe(state)
      const { p1, t1 } = lastCurve()
      for (const late of [step, 2 * step]) expect(apart(evaluateCurve(lastCurve(), t1 + late), onEarth(p1, late))).toBeLessThan(0.01)
    })

  // One frame at 10,000x, the most allowed in a low orbit. The curve is 1.4 km off then; going straight on would be some 100 km off.
  it('follow an orbit on for one step at high warp', () => {
    const step = 10_000 / 60
    launch('earth', [6_371_000 + 400_000, 0, 0], [0, 0, 7672])
    for (let i = 1; i <= 5; i++) {
      const before = lastCurve()
      send({ type: 'advance', targetTime: i * step, bodyCurves })
      if (i > 1) expect(apart(evaluateCurve(before, i * step), lastCurve().p1)).toBeLessThan(1500)
    }
  })
})

describe('vehicle worker planned burn', () => {
  // The slow one spends several slices of physics on a frame.
  it.each([60, 20])('cuts off a multi-part craft on the planned speed change, at %i frames a second', (rate) => {
    const lander = moonLanding.vehicles[0]
    send({
      type: 'init',
      bodyCurves,
      bodyGMs: [['earth', 0], ['moon', 0]],
      bodySurfaces: [['earth', 6_371_000, 7.29e-5, 0], ['moon', MOON_RADIUS, 0, 0]],
      vehicles: [{
        id: 'craft', parentId: 'earth', position: { sector: [0, 0, 0], local: [-20_000_000, 0, 0] }, velocity: [0, 0, 0],
        resources: { ...lander.resources, mass: 33_000 },
        aero: lander.aero as VehicleAero,
        parts: lander.parts as unknown as PartInstance[],
        partDefs: lander.partDefs as unknown as [string, PartDefinition][],
      }],
    })
    // Settle on a new heading before the engine lights, as a real burn does.
    send({ type: 'set-attitude-target', id: 'craft', target: { kind: 'seek-forward', vector: [-0.8, 0, 0.6] } })
    for (let i = 1; i <= 30 * rate; i++) send({ type: 'advance', targetTime: i / rate, bodyCurves })
    send({ type: 'set-throttle', id: 'craft', value: 1 })
    let remaining = 50
    for (let i = 30 * rate + 1; i <= 35 * rate && remaining > 1e-6; i++) {
      send({ type: 'advance', targetTime: i / rate, bodyCurves, burns: { craft: { direction: [-0.8, 0, 0.6], remaining } } })
      remaining -= trajectories().at(-1)!.burnDeltaV.craft ?? 0
    }
    expect(remaining).toBeCloseTo(0, 6)
    expect(lastControls().throttle).toBe(0)
  })

  it('delivers exactly the planned speed change, then cuts the engine', () => {
    // Zero gravity, so every change in velocity is the engine's. Init points the nose along -X here.
    launch('earth', [-20_000_000, 0, 0], [0, 0, 0], 0)
    send({ type: 'set-throttle', id: 'craft', value: 1 })
    let remaining = 100
    for (let i = 1; i <= 120 && remaining > 0; i++) {
      send({ type: 'advance', targetTime: i / 60, bodyCurves, burns: { craft: { direction: [-1, 0, 0], remaining } } })
      remaining -= trajectories().at(-1)!.burnDeltaV.craft ?? 0
    }
    expect(remaining).toBeCloseTo(0, 6)
    expect(lastControls().throttle).toBe(0)
    expect(trajectories().at(-1)!.curves[0].v1[0]).toBeCloseTo(-100, 1)
  })
})
