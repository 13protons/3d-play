import { partDefsFor } from '../../../data/partCatalog'
import { craftOf } from '../../../data/__fixtures__/craftOf'
import { ConeGeometry, CylinderGeometry, type BufferGeometry } from 'three'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import finnedRocket from '../../../../public/data/scenarios/finned-rocket.json'
import { stageShapes } from '../shapes'
import { buildSkeleton } from '../../vehicle/aggregation'
import { mat3FromQuaternion, mat3MulVec, type Vec3 } from '../../vehicle/mat3'
import type { PartDefinition } from '../../vehicle/parts'
import type { PartInstance, TrajectoryCurve, VehicleWorkerInbound, VehicleWorkerOutbound } from '../../types'
import { allFins, steerFins, type Fin, type Flow } from '../fins'
import { measure } from '../measure'

const craft = craftOf(finnedRocket)
const parts = craft.parts
const partDefs = partDefsFor(craft.parts)
const { fins } = buildSkeleton(parts, new Map(partDefs))
const towards = (degrees: number, speed: number): Vec3 => [0, speed * Math.sin(degrees * Math.PI / 180), speed * Math.cos(degrees * Math.PI / 180)]
const flow = (change: Partial<Flow> = {}): Flow => ({ velocity: [0, 0, 200], spin: [0, 0, 0], centerOfMass: [0, 0, 1], density: 1, speedOfSound: 320, ...change })

describe('fins', () => {
  const one: Fin = { instanceId: 'one', position: [0, 0, 0], out: [1, 0, 0], normal: [0, 1, 0], forward: [0, 0, 1], span: 2, chord: 2, steerRange: 0.2, steerRate: 1, controlLevel: 1 }
  const lift = (degrees: number, speed = 32) =>
    -allFins([one], [0], flow({ velocity: towards(degrees, speed), centerOfMass: [0, 0, 0] })).force[1] / (0.5 * speed ** 2 * 4)

  it('lift as short wings do, and stall', () => {
    // A wing twice as wide as long gets 2.5 per radian in slow air.
    expect(lift(2) / (2 * Math.PI / 180)).toBeCloseTo(2.6, 0)
    expect(lift(-5)).toBeCloseTo(-lift(5), 6)
    expect(lift(0)).toBeCloseTo(0, 9)
    expect(lift(90)).toBeCloseTo(1.2, 1)
    for (let angle = 0; angle <= 90; angle++) expect(lift(angle)).toBeLessThan(1.25)
  })

  it('lift without a jump at the speed of sound, and less far beyond it', () => {
    expect(Math.abs(lift(3, 321) - lift(3, 319))).toBeLessThan(0.01)
    expect(lift(3, 1600)).toBeLessThan(lift(3, 320) / 2)
  })

  it('turn by themselves to twist the craft as asked, about every axis', () => {
    for (const axis of [0, 1, 2]) {
      for (const way of [-20_000, 20_000]) {
        const wanted = [0, 1, 2].map((k) => (k === axis ? way : 0)) as Vec3
        const got = allFins(fins, steerFins(fins, wanted, flow()), flow()).torque
        for (const k of [0, 1, 2]) expect(Math.abs(got[k] - wanted[k]), `axis ${axis}, twist ${k}`).toBeLessThan(2500)
      }
    }
  })

  it('turn half as far at half the control level, and in half the pressure it takes', () => {
    const wanted: Vec3 = [1e9, 0, 0]
    const full = steerFins(fins, wanted, flow())
    const half = steerFins(fins.map((fin) => ({ ...fin, controlLevel: 0.5 })), wanted, flow())
    half.forEach((angle, i) => expect(angle).toBeCloseTo(full[i] / 2, 9))
    // 250 Pa.
    const thin = steerFins(fins, wanted, flow({ density: 500 / 200 ** 2 }))
    expect(Math.max(...thin.map(Math.abs))).toBeCloseTo(fins[0].steerRange / 2, 6)
  })

  it('slow every spin', () => {
    for (const axis of [0, 1, 2]) {
      const spin = [0, 1, 2].map((k) => (k === axis ? 1 : 0)) as Vec3
      expect(allFins(fins, [0, 0, 0, 0], flow({ spin })).torque[axis], `axis ${axis}`).toBeLessThan(-100)
    }
  })

  it('twist without a jump as they pass side on to the wind', () => {
    const twist = (degrees: number) => allFins([one], [0], flow({ velocity: towards(degrees, 32), centerOfMass: [0, 0, 0] })).torque[0]
    expect(Math.abs(twist(90.1) - twist(89.9))).toBeLessThan(Math.abs(twist(45)) / 50)
  })

  it('never turn past their reach, and stay still when fixed or without air', () => {
    const most = Math.max(...steerFins(fins, [1e9, 0, 0], flow()).map(Math.abs))
    expect(most).toBeCloseTo(15 * Math.PI / 180, 6)
    expect(steerFins(fins.map((fin) => ({ ...fin, steerRange: 0 })), [1e5, 0, 0], flow())).toEqual([0, 0, 0, 0])
    expect(steerFins(fins, [1e5, 0, 0], flow({ density: 0 }))).toEqual([0, 0, 0, 0])
    expect(steerFins(fins, [1e5, 0, 0], flow({ velocity: [0, 0, 0] }))).toEqual([0, 0, 0, 0])
  })
})

describe('a rocket with nothing else to hold it', () => {
  type Controls = Extract<VehicleWorkerOutbound, { type: 'vehicle-controls' }>
  let controls: Controls
  // A can with a pointed nose is close enough to the meshes here.
  const upright = (shape: BufferGeometry) => [...shape.rotateX(Math.PI / 2).toNonIndexed().attributes.position.array]
  const body = measure(stageShapes(parts, new Map([['small-booster', upright(new CylinderGeometry(2, 2, 12, 24))], ['capsule-without-wheels', upright(new ConeGeometry(1.6, 4, 24))]]))[0].triangles, 0.1)

  beforeEach(() => {
    vi.resetModules()
    vi.stubGlobal('onmessage', null)
    vi.stubGlobal('postMessage', (message: VehicleWorkerOutbound) => { if (message.type === 'vehicle-controls') controls = message })
  })

  /** Full power up from 1 km, drifting aside; `lean` is the way to steer, if at all. Returns the largest angles to the wind and to `lean`, once flying. */
  async function launch(defs: [string, PartDefinition][], instances: PartInstance[], lean?: Vec3) {
    await import('../../vehicle/worker')
    const send = (data: VehicleWorkerInbound) => (globalThis.onmessage as unknown as (event: { data: VehicleWorkerInbound }) => void)({ data })
    const earth: TrajectoryCurve = { id: 'earth', parentId: '', p0: [0, 0, 0], v0: [0, 0, 0], t0: 0, p1: [0, 0, 0], v1: [0, 0, 0], t1: 0 }
    send({
      type: 'init',
      bodyCurves: [earth],
      bodyGMs: [['earth', 3.986e14]],
      bodySurfaces: [['earth', 6_371_000, 7.292e-5, 0, { loadRadiusMultiplier: 1.25, model: 'exponential', surfaceDensity: 1.225, scaleHeight: 8500, maxAltitude: 140_000 }]],
      vehicles: [{
        id: 'craft', parentId: 'earth', position: { sector: [0, 0, 0], local: [-6_372_000, 0, 0] }, velocity: [-100, 0, 465 + 9],
        resources: { ...craft.resources, mass: craft.resources.dryMass + craft.resources.fuelMass },
        parts: structuredClone(instances),
        partDefs: defs,
      }],
    })
    send({ type: 'air-table', id: 'craft', stage: 0, table: body })
    send({ type: 'set-throttle', id: 'craft', value: 1 })
    let [toWind, toLean] = [0, 0]
    for (let step = 1; step <= 40 * 60; step++) {
      if (step === 5 * 60 && lean) send({ type: 'set-attitude-target', id: 'craft', target: { kind: 'seek-forward', vector: lean } })
      send({ type: 'advance', targetTime: step / 60, bodyCurves: [earth] })
      if (step < 15 * 60) continue
      toWind = Math.max(toWind, controls.windAngle! * 180 / Math.PI)
      const nose = mat3MulVec(mat3FromQuaternion(controls.orientation), [0, 0, 1])
      if (lean) toLean = Math.max(toLean, Math.acos(Math.min(1, nose[0] * lean[0] + nose[1] * lean[1] + nose[2] * lean[2])) * 180 / Math.PI)
    }
    return { toWind, toLean }
  }

  const fixed = partDefs.map(([id, def]): [string, PartDefinition] => [id, { ...def, modules: def.modules.map((one) => (one.kind === 'fin' ? { ...one, steerRange: 0 } : one)) }])

  it('flies into the wind with fixed fins, and swings round without', async () => {
    const withFins = await launch(fixed, parts)
    vi.resetModules()
    const without = await launch(partDefs, parts.filter(({ defId }) => defId !== 'fin'))
    expect(withFins.toWind).toBeLessThan(5)
    expect(without.toWind).toBeGreaterThan(20)
  })

  it('goes where its fins steer it', async () => {
    const lean: Vec3 = [-Math.cos(0.15), Math.sin(0.15), 0]
    expect((await launch(partDefs, parts, lean)).toLean).toBeLessThan(3)
  })
})
