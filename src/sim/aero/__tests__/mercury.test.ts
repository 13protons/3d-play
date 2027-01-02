/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import orbit from '../../../../public/data/scenarios/mercury-orbit.json'
import { partDefsFor } from '../../../data/partCatalog'
import { craftOf } from '../../../data/__fixtures__/craftOf'
import type { TrajectoryCurve, VehicleWorkerInbound, VehicleWorkerOutbound } from '../../types'
import type { Vec3 } from '../../vehicle/mat3'
import { measure } from '../measure'
import { stageShapes, trianglesOf } from '../shapes'

const RADIUS = 6_371_000
const GM = 3.986e14
const earth: TrajectoryCurve = { id: 'earth', parentId: '', p0: [0, 0, 0], v0: [0, 0, 0], t0: 0, p1: [0, 0, 0], v1: [0, 0, 0], t1: 0 }

/** The model without its materials, whose pictures only load in a browser. */
function bare(glb: Uint8Array<ArrayBuffer>): ArrayBuffer {
  const length = new DataView(glb.buffer).getUint32(12, true)
  const { meshes, ...rest } = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as { meshes: { primitives: { material?: number }[] }[]; materials?: unknown }
  for (const { primitives } of meshes) for (const primitive of primitives) delete primitive.material
  glb.set(new TextEncoder().encode(JSON.stringify({ ...rest, meshes, materials: undefined }).padEnd(length)), 20)
  return glb.buffer
}

it('flies the Mercury kit to orbit, and lets the pod go there', async () => {
  const craft = craftOf(orbit)
  const parts = craft.parts
  const partDefs = partDefsFor(parts)
  const shapes = new Map(await Promise.all(partDefs.map(async ([id, { meshId }]) => {
    return [id, trianglesOf((await new GLTFLoader().parseAsync(bare(new Uint8Array(await readFile(`public/models/parts/${meshId}.glb`))), '')).scene)] as const
  })))
  let controls: Extract<VehicleWorkerOutbound, { type: 'vehicle-controls' }> | undefined
  let curve: TrajectoryCurve | undefined
  vi.stubGlobal('onmessage', null)
  vi.stubGlobal('postMessage', (message: VehicleWorkerOutbound) => {
    if (message.type === 'vehicle-controls' && message.id === 'craft') controls = message
    if (message.type === 'vehicle-trajectories') curve = message.curves[0]
  })
  await import('../../vehicle/worker')
  const send = (data: VehicleWorkerInbound) => (globalThis.onmessage as unknown as (event: { data: VehicleWorkerInbound }) => void)({ data })
  send({
    type: 'init',
    bodyCurves: [earth],
    bodyGMs: [['earth', GM]],
    bodySurfaces: [['earth', RADIUS, 7.292e-5, 0, { loadRadiusMultiplier: 1.25, model: 'exponential', surfaceDensity: 1.225, scaleHeight: 8500, maxAltitude: 140_000 }]],
    vehicles: [{
      id: 'craft', parentId: 'earth', position: { sector: [0, 0, 0], local: [-RADIUS, 0, 0] }, velocity: [0, 0, 465],
      resources: { ...craft.resources, mass: craft.resources.dryMass + craft.resources.fuelMass }, aero: craft.aero, parts: structuredClone(parts), partDefs,
    }],
  })
  for (const { stage, triangles } of stageShapes(parts, shapes)) send({ type: 'air-table', id: 'craft', stage, table: measure(triangles, 0.1) })

  let [perigee, windiest] = [-Infinity, 0]
  for (let t = 0.05; t < 900 && perigee < 150_000; t += 0.05) {
    const position = curve?.p1 ?? [-RADIUS, 0, 0]
    const v = curve?.v1 ?? [0, 0, 465]
    const r = Math.hypot(...position)
    const up = position.map((value) => value / r)
    const along = [up[2], 0, -up[0]]
    const height = r - RADIUS
    const climbing = v.reduce((sum, value, k) => sum + value * up[k], 0)
    const speed2 = v.reduce((sum, value) => sum + value ** 2, 0)
    const size = 1 / (2 / r - speed2 / GM)
    perigee = size * (1 - Math.sqrt(Math.max(0, 1 - (r * r * (speed2 - climbing ** 2)) / (GM * size)))) - RADIUS
    const upper = controls?.currentStage === 1
    // The booster leans over as it climbs. The upper engine is weak, so it lifts only as much as it takes to come level at 190 km.
    const lift = (GM / r ** 2 - (speed2 - climbing ** 2) / r + ((190_000 - height) / 60 - climbing) / 20) / (100_000 / (controls?.mass ?? 1))
    const lean = upper ? Math.PI / 2 - Math.asin(Math.min(0.8, Math.max(-0.5, lift))) : Math.min(1, Math.sqrt(Math.max(0, height - 500) / 70_000)) * 1.15
    send({ type: 'set-attitude-target', id: 'craft', target: { kind: 'seek-forward', vector: up.map((value, k) => value * Math.cos(lean) + along[k] * Math.sin(lean)) as Vec3 } })
    send({ type: 'set-throttle', id: 'craft', value: 1 })
    if (!upper && (controls?.fuelMass ?? Infinity) <= 12_801) send({ type: 'stage', id: 'craft' })
    send({ type: 'advance', targetTime: t, bodyCurves: [earth] })
    expect(controls!.surfaceState).not.toBe('crashed')
    if (height > 1000 && height < 40_000) windiest = Math.max(windiest, controls!.windAngle! * 180 / Math.PI)
  }
  expect(perigee).toBeGreaterThan(150_000)
  expect(windiest).toBeLessThan(15)
  // Enough to come home again.
  expect(controls!.fuelMass).toBeGreaterThan(500)

  send({ type: 'set-throttle', id: 'craft', value: 0 })
  send({ type: 'stage', id: 'craft' })
  expect(controls!.mass).toBe(1400)
}, 30_000)
