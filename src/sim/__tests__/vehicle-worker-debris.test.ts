import { beforeEach, expect, it, vi } from 'vitest'
import ascent from '../../../public/data/scenarios/two-stage-ascent.json'
import mercury from '../../../public/data/scenarios/mercury-orbit.json'
import { craftOf } from '../../data/__fixtures__/craftOf'
import { partDefsFor } from '../../data/partCatalog'
import { assembleShip } from '../../data/ship'
import type { TrajectoryCurve, VehicleWorkerInbound, VehicleWorkerOutbound } from '../types'
import { evaluateCurve } from '../curves'
import { mat3FromQuaternion, mat3MulVec, mat3Transpose, vec3Add, vec3Cross, vec3Scale, vec3Sub, type Vec3 } from '../vehicle/mat3'

type Of<T extends VehicleWorkerOutbound['type']> = Extract<VehicleWorkerOutbound, { type: T }>

const RADIUS = 6_371_000
const earth: TrajectoryCurve = { id: 'earth', parentId: '', p0: [0, 0, 0], v0: [0, 0, 0], t0: 0, p1: [0, 0, 0], v1: [0, 0, 0], t1: 0 }
const craft = craftOf(ascent)
let posted: VehicleWorkerOutbound[] = []
const send = (data: VehicleWorkerInbound) => (globalThis.onmessage as unknown as (event: { data: VehicleWorkerInbound }) => void)({ data })
const all = <T extends VehicleWorkerOutbound['type']>(type: T) => posted.filter((m): m is Of<T> => m.type === type)
const controls = (id: string) => all('vehicle-controls').filter((m) => m.id === id).at(-1)!
const curve = (id: string) => all('vehicle-trajectories').at(-1)!.curves.find((one) => one.id === id)

beforeEach(async () => {
  posted = []
  vi.resetModules()
  vi.stubGlobal('onmessage', null)
  vi.stubGlobal('postMessage', (message: VehicleWorkerOutbound) => posted.push(message))
  await import('../vehicle/worker')
})

function start(height: number, velocity: Vec3, { parts = craft.parts, gm = 0 } = {}) {
  send({
    type: 'init',
    bodyCurves: [earth],
    bodyGMs: [['earth', gm]],
    bodySurfaces: [['earth', RADIUS, 0, 0]],
    vehicles: [{
      id: 'craft', parentId: 'earth', position: { sector: [0, 0, 0], local: [-RADIUS - height, 0, 0] }, velocity,
      resources: { ...craft.resources, mass: craft.resources.dryMass + craft.resources.fuelMass },
      parts: structuredClone(parts), partDefs: partDefsFor(parts),
    }],
  })
}
function fly(from: number, to: number, step = 1 / 60) {
  for (let t = from + step; t < to + step / 2; t += step) send({ type: 'advance', targetTime: t, bodyCurves: [earth] })
}
/** Where the origin of the parts is, which no staging moves. */
const origin = (position: Vec3, id: string) => vec3Sub(position, mat3MulVec(mat3FromQuaternion(controls(id).orientation), controls(id).centerOfMass!))
const expectClose = (a: Vec3, b: Vec3, digits: number) => a.forEach((value, i) => expect(value).toBeCloseTo(b[i], digits))

it('drops a stage that goes on from its place with its spin, and shares the push', () => {
  start(100_000, [-50, 0, 0], { parts: craftOf(mercury).parts })
  send({ type: 'set-attitude', id: 'craft', pitch: 1, yaw: 0, roll: 0 })
  fly(0, 2)
  send({ type: 'set-attitude', id: 'craft', pitch: 0, yaw: 0, roll: 0 })
  fly(2, 2 + 1 / 60)
  const before = { ...controls('craft'), curve: curve('craft')!, origin: origin(curve('craft')!.p1, 'craft') }
  expect(Math.abs(before.angularVelocity[0])).toBeGreaterThan(0.001)

  send({ type: 'stage', id: 'craft' })
  const [{ debris: [{ id, parts }], curves, jettisoned }] = all('vehicle-structure')
  expect([...parts].sort()).toEqual([...jettisoned].sort())
  const [rest, piece] = curves
  for (const one of curves) expectClose(origin(one.p1, one.id), before.origin, 6)
  expect(controls(id).angularVelocity).toEqual(before.angularVelocity)
  expect(controls('craft').mass! + controls(id).mass!).toBeCloseTo(before.mass!, 6)
  const momentum = vec3Add(vec3Scale(rest.v1, controls('craft').mass!), vec3Scale(piece.v1, controls(id).mass!))
  expectClose(vec3Scale(momentum, 1 / before.mass!), before.curve.v1, 6)
  // Aside, they part only as the spin swings them.
  const apart = mat3MulVec(mat3Transpose(mat3FromQuaternion(before.orientation)), vec3Sub(piece.v1, rest.v1))
  const swing = vec3Cross(before.angularVelocity, vec3Sub(controls(id).centerOfMass!, controls('craft').centerOfMass!))
  expect(Math.abs(swing[1])).toBeGreaterThan(0.001)
  expectClose([apart[0], apart[1], 0], [swing[0], swing[1], 0], 6)
  // A frame drawn late goes on along the way.
  for (const one of curves) expectClose(evaluateCurve(one, one.t1 + 0.1), vec3Add(one.p1, vec3Scale(one.v1, 0.1)), 4)

  const gap = () => Math.hypot(...vec3Sub(curve('craft')!.p1, curve(id)!.p1))
  fly(2 + 1 / 60, 3)
  const soon = gap()
  fly(3, 8)
  expect(gap()).toBeGreaterThan(soon + 1)
})

it('leaves the stage that it drops on the ground standing, and stands on it until its engine lifts it off', () => {
  start(0, [0, 0, 0], { gm: 3.986e14 })
  fly(0, 0.5)
  const before = origin(curve('craft')!.p1, 'craft')
  send({ type: 'stage', id: 'craft' })
  const [{ debris: [{ id }] }] = all('vehicle-structure')
  fly(0.5, 1.5)
  expectClose(origin(curve('craft')!.p1, 'craft'), before, 4)
  expectClose(origin(curve(id)!.p1, id), before, 4)
  send({ type: 'set-throttle', id: 'craft', value: 1 })
  fly(1.5, 3)
  expect(-curve('craft')!.p1[0] + before[0]).toBeGreaterThan(1)
  expect(controls(id).surfaceState).toBe('landed')
})

it.each(['before', 'after'])('stays on the stage below while its engine is too weak to lift it, throttled up %s staging', (when) => {
  const throttle = () => send({ type: 'set-throttle', id: 'craft', value: 0.1 })
  start(0, [0, 0, 0], { parts: craftOf(mercury).parts, gm: 3.986e14 })
  if (when === 'before') throttle()
  fly(0, 0.5)
  const before = origin(curve('craft')!.p1, 'craft')
  send({ type: 'stage', id: 'craft' })
  if (when === 'after') throttle()
  fly(0.5, 3)
  expect(controls('craft')).toMatchObject({ surfaceState: 'flying', heldUp: true })
  expectClose(origin(curve('craft')!.p1, 'craft'), before, 1)
})

it('pushes what was on the nose ahead', () => {
  const { parts } = assembleShip({ format: 1, name: 'Tower', parts: [
    { id: 'pod', part: 'crew-pod' },
    { id: 'ring', part: 'decoupler-ring', on: 'pod', at: 'top', by: 'bottom' },
    { id: 'tower', part: 'short-tank', on: 'ring', at: 'top', by: 'bottom' },
  ] })
  start(100_000, [0, 0, 0], { parts })
  fly(0, 0.1)
  send({ type: 'stage', id: 'craft' })
  const [{ debris: [{ id }] }] = all('vehicle-structure')
  const ahead = () => mat3MulVec(mat3Transpose(mat3FromQuaternion(controls('craft').orientation)), vec3Sub(curve(id)!.p1, curve('craft')!.p1))[2]
  fly(0.1, 0.2)
  const soon = ahead()
  expect(soon).toBeGreaterThan(0)
  fly(0.2, 2)
  expect(ahead()).toBeGreaterThan(soon + 0.5)
})

it('does not stage a wreck', () => {
  start(200, [100, 0, 0], { gm: 3.986e14 })
  fly(0, 3)
  expect(controls('craft').surfaceState).toBe('crashed')
  send({ type: 'stage', id: 'craft' })
  expect(all('vehicle-structure')).toEqual([])
})

it('forgets a piece that crashes, and keeps no more than four', () => {
  start(200, [0, 0, 0], { gm: 3.986e14 })
  send({ type: 'set-throttle', id: 'craft', value: 1 })
  send({ type: 'stage', id: 'craft' })
  const [{ debris: [{ id }] }] = all('vehicle-structure')
  fly(0, 10)
  expect(all('debris-gone')).toEqual([{ type: 'debris-gone', ids: [id] }])
  expect(curve(id)).toBeUndefined()

  const [root, ...rest] = craft.parts.filter(({ defId }) => defId !== 'strake')
  const stack = [root, ...rest, ...[1, 2, 3, 4, 5].map((n) => ({ ...rest[0], instanceId: `more-${n}`, stage: n }))]
  start(100_000, [0, 0, 0], { parts: stack.map((part) => part === root ? { ...part, stage: 9 } : part) })
  fly(0, 0.1)
  for (let n = 0; n < 6; n++) send({ type: 'stage', id: 'craft' })
  fly(0.1, 0.2)
  expect(all('vehicle-trajectories').at(-1)!.curves).toHaveLength(5)
})
