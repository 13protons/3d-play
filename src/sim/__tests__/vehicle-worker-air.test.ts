import { partDefsFor } from '../../data/partCatalog'
import { craftOf } from '../../data/__fixtures__/craftOf'
import { ConeGeometry } from 'three'
import { beforeEach, expect, it, vi } from 'vitest'
import finnedRocket from '../../../public/data/scenarios/finned-rocket.json'
import { measure } from '../aero/measure'
import type { TrajectoryCurve, VehicleAero, VehicleWorkerInbound, VehicleWorkerOutbound } from '../types'
import type { PartDefinition } from '../vehicle/parts'

type Vec3 = [number, number, number]
type Controls = Extract<VehicleWorkerOutbound, { type: 'vehicle-controls' }>

const RADIUS = 6_371_000
const craft = craftOf(finnedRocket)
const parts = craft.parts
const partDefs = partDefsFor(craft.parts)
const earth: TrajectoryCurve = { id: 'earth', parentId: '', p0: [0, 0, 0], v0: [0, 0, 0], t0: 0, p1: [0, 0, 0], v1: [0, 0, 0], t1: 0 }
const send = (data: VehicleWorkerInbound) => (globalThis.onmessage as unknown as (event: { data: VehicleWorkerInbound }) => void)({ data })
let controls: Controls

beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal('onmessage', null)
  vi.stubGlobal('postMessage', (message: VehicleWorkerOutbound) => { if (message.type === 'vehicle-controls') controls = message })
  await import('../vehicle/worker')
})

/** Its nose starts straight up, and velocity is through still air. */
function launch(height: number, velocity: Vec3, instances = parts, defs = partDefs) {
  send({
    type: 'init',
    bodyCurves: [earth],
    bodyGMs: [['earth', 3.986e14]],
    bodySurfaces: [['earth', RADIUS, 0, 0, { loadRadiusMultiplier: 1.25, model: 'exponential', surfaceDensity: 1.225, scaleHeight: 8500, maxAltitude: 140_000 }]],
    vehicles: [{
      id: 'craft', parentId: 'earth', position: { sector: [0, 0, 0], local: [-RADIUS - height, 0, 0] }, velocity,
      resources: { ...craft.resources, mass: craft.resources.dryMass + craft.resources.fuelMass },
      aero: craft.aero as VehicleAero,
      parts: structuredClone(instances),
      partDefs: defs,
    }],
  })
}
function fly(from: number, to: number, rate: number, each = () => {}) {
  for (let i = Math.round(from * rate) + 1; i <= Math.round(to * rate); i++) {
    send({ type: 'advance', targetTime: i / rate, bodyCurves: [earth] })
    each()
  }
}
const turns = () => controls.finAngles!.map(([, angle]) => angle)

it('swings a falling capsule no harder in a slow game than in a quick one', async () => {
  const table = measure(Float32Array.from(new ConeGeometry(1.6, 4, 24).rotateX(Math.PI / 2).toNonIndexed().attributes.position.array), 0.1)
  const most: number[] = []
  for (const rate of [60, 30, 12]) {
    vi.resetModules()
    await import('../vehicle/worker')
    launch(60_000, [2000, 0, 6700], [{ ...parts.find(({ defId }) => defId === 'capsule-without-wheels')!, parentInstanceId: null, localPosition: [0, 0, 0] }])
    send({ type: 'air-table', id: 'craft', stage: 0, table })
    let spin = 0
    fly(0, 24, rate, () => { spin = Math.max(spin, Math.hypot(...controls.angularVelocity)) })
    most.push(spin)
  }
  expect(most[0]).toBeGreaterThan(0.5)
  for (const spin of most.slice(1)) expect(spin / most[0]).toBeCloseTo(1, 1)
})

it('steers with its fins before the craft is measured, and holds them straight in time warp', () => {
  launch(1000, [-200, 0, 0])
  send({ type: 'set-attitude-target', id: 'craft', target: { kind: 'seek-forward', vector: [-Math.cos(0.3), Math.sin(0.3), 0] } })
  let turned = 0
  fly(0, 0.5, 60, () => { turned = Math.max(turned, ...turns().map(Math.abs)) })
  expect(controls.airMeasured).toBe(false)
  expect(turned).toBeGreaterThan(0.05)
  expect(Math.max(...turns().map(Math.abs))).toBeGreaterThan(0.01)
  send({ type: 'set-warp', rate: 10 })
  fly(0.5, 2, 6)
  for (const angle of turns()) expect(angle).toBeCloseTo(0, 9)
})

it('turns its fins less when its engine helps', async () => {
  const swivels = partDefs.map(([id, def]): [string, PartDefinition] => [id, { ...def, modules: def.modules.map((mod) => (mod.kind === 'engine' ? { ...mod, gimbalRange: 8, gimbalRate: 1000 } : mod)) }])
  const most: number[] = []
  for (const defs of [partDefs, swivels]) {
    vi.resetModules()
    await import('../vehicle/worker')
    launch(1000, [-200, 0, 0], parts, defs)
    send({ type: 'set-throttle', id: 'craft', value: 1 })
    send({ type: 'set-attitude-target', id: 'craft', target: { kind: 'seek-forward', vector: [-Math.cos(0.05), Math.sin(0.05), 0] } })
    let turned = 0
    fly(0, 0.5, 60, () => { turned = Math.max(turned, ...turns().map(Math.abs)) })
    most.push(turned)
  }
  expect(most[1]).toBeLessThan(most[0] / 2)
})

it('has the air push behind the centre of mass of a craft with fins at its tail', () => {
  launch(1000, [-200, 0, 20])
  fly(0, 0.1, 60)
  expect(controls.centerOfPressure![2]).toBeLessThan(controls.centerOfMass![2])
})

it('says nothing of the air where there is none', () => {
  launch(1000, [-200, 0, 0])
  fly(0, 0.1, 60)
  expect(controls.mach).toBeGreaterThan(0)
  launch(200_000, [-200, 0, 0])
  fly(0, 0.1, 60)
  expect([controls.mach, controls.windAngle, controls.dynamicPressure, controls.centerOfPressure]).toEqual([undefined, undefined, undefined, undefined])
})
