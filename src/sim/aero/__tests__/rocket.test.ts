/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import ascent from '../../../../public/data/scenarios/two-stage-ascent.json'
import { stageShapes, trianglesOf } from '../shapes'
import type { PartInstance, TrajectoryCurve, VehicleAero, VehicleAttitude, VehicleEngine, VehicleResources, VehicleWorkerInbound, VehicleWorkerOutbound } from '../../types'
import type { PartDefinition } from '../../vehicle/parts'
import { mat3FromQuaternion, mat3MulVec, type Vec3 } from '../../vehicle/mat3'
import { measure } from '../measure'
import { airLoads } from '../table'

type Controls = Extract<VehicleWorkerOutbound, { type: 'vehicle-controls' }>

const RADIUS = 6_371_000
const GM = 3.986e14
const earth: TrajectoryCurve = { id: 'earth', parentId: '', p0: [0, 0, 0], v0: [0, 0, 0], t0: 0, p1: [0, 0, 0], v1: [0, 0, 0], t1: 0 }
const craft = ascent.vehicles[0]
const parts = craft.parts as unknown as PartInstance[]
const partDefs = craft.partDefs as unknown as [string, PartDefinition][]

describe('the two-stage rocket in the air', () => {
  let tables: Map<number, Float32Array>
  beforeAll(async () => {
    const shapes = new Map(await Promise.all(partDefs.filter(([, { meshId }]) => meshId).map(async ([id, { meshId }]) => {
      const file = new Uint8Array(await readFile(`public/models/parts/${meshId}.glb`))
      return [id, trianglesOf((await new GLTFLoader().parseAsync(file.buffer, '')).scene)] as const
    })))
    tables = new Map(stageShapes(parts, shapes).map(({ stage, triangles }) => [stage, measure(triangles, 0.1)]))
  }, 30_000)
  /** Drag coefficient on the booster's cross section, and where along the craft the side push acts. */
  const fly = (stage: number, degrees: number, mach: number) => {
    const angle = degrees * Math.PI / 180
    const wind: Vec3 = [Math.sin(angle), 0, Math.cos(angle)]
    const speed = mach * 320
    const { force, torque } = airLoads(tables.get(stage)!, { velocity: wind.map((value) => value * speed) as Vec3, spin: [0, 0, 0], centerOfMass: [0, 0, 0], density: 1, speedOfSound: 320 })
    return { drag: -(force[0] * wind[0] + force[2] * wind[2]) / (0.5 * speed ** 2 * Math.PI * 4), pushAt: torque[1] / force[0] }
  }

  /** Puts the rocket on the ground at full power, in a physics worker of its own. `controlLevel` is that of its engines. */
  async function board(measured = true, controlLevel = 1, strakes = true) {
    const now: { controls?: Controls; curve?: TrajectoryCurve } = {}
    vi.resetModules()
    vi.stubGlobal('onmessage', null)
    vi.stubGlobal('postMessage', (message: VehicleWorkerOutbound) => {
      if (message.type === 'vehicle-controls') now.controls = message
      if (message.type === 'vehicle-trajectories') now.curve = message.curves[0]
    })
    await import('../../vehicle/worker')
    const send = (data: VehicleWorkerInbound) => (globalThis.onmessage as unknown as (event: { data: VehicleWorkerInbound }) => void)({ data })
    const { resources, engine, attitude, aero } = structuredClone(craft) as unknown as { resources: VehicleResources; engine: VehicleEngine; attitude: VehicleAttitude; aero: VehicleAero }
    send({
      type: 'init',
      bodyCurves: [earth],
      bodyGMs: [['earth', GM]],
      bodySurfaces: [['earth', RADIUS, 7.292e-5, 0, { loadRadiusMultiplier: 1.25, model: 'exponential', surfaceDensity: 1.225, scaleHeight: 8500, maxAltitude: 140_000 }]],
      vehicles: [{
        id: 'craft', parentId: 'earth', position: { sector: [0, 0, 0], local: [-RADIUS, 0, 0] }, velocity: [0, 0, 465],
        resources, engine, attitude, aero, parts: structuredClone(parts).filter(({ defId }) => strakes || defId !== 'strake').map((part) => ({ ...part, controlLevel })), partDefs,
      }],
    })
    if (measured) for (const [stage, table] of tables) send({ type: 'air-table', id: 'craft', stage, table })
    send({ type: 'set-throttle', id: 'craft', value: 1 })
    return { now, send }
  }

  /** Climbs straight up until near the speed of sound, then turns. Returns the largest angle to the wind in the next 15 s. */
  async function turn(degrees: number, controlLevel = 1, strakes = true) {
    const { now, send } = await board(true, controlLevel, strakes)
    let most = 0
    for (let step = 1; step < 60 * 60; step++) {
      const lean = step < 45 * 60 ? 0 : degrees * Math.PI / 180
      send({ type: 'set-attitude-target', id: 'craft', target: { kind: 'seek-forward', vector: [-Math.cos(lean), 0, Math.sin(lean)] } })
      send({ type: 'advance', targetTime: step / 60, bodyCurves: [earth] })
      if (lean) most = Math.max(most, now.controls!.windAngle! * 180 / Math.PI)
    }
    return most
  }

  /** Flies a plain climb to a 200 km orbit, steering by height alone. */
  async function climb(measured: boolean, step: number) {
    const { now, send } = await board(measured)
    const seen = { off: 0, pressed: 0, perigee: -Infinity, fuel: 0 }
    let staged = false
    for (let t = step; t < 1500; t += step) {
      const { curve, controls } = now
      const [x, y, z] = curve?.p1 ?? [-RADIUS, 0, 0]
      const v = curve?.v1 ?? [0, 0, 465]
      const r = Math.hypot(x, y, z)
      const up = [x / r, y / r, z / r]
      const height = r - RADIUS
      const climbing = v[0] * up[0] + v[1] * up[1] + v[2] * up[2]
      const speed2 = v[0] ** 2 + v[1] ** 2 + v[2] ** 2
      const size = 1 / (2 / r - speed2 / GM)
      const round = Math.sqrt(Math.max(0, 1 - (r * r * (speed2 - climbing ** 2)) / (GM * size)))
      const [apogee, perigee] = [size * (1 + round) - RADIUS, size * (1 - round) - RADIUS]
      Object.assign(seen, { perigee, fuel: controls?.fuelMass ?? 0 })
      if (perigee > 150_000 || controls?.surfaceState === 'crashed') break
      const high = apogee > 200_000
      // Across the ground is up turned a quarter about y, the way the planet turns.
      const along = [up[2], 0, -up[0]]
      const lean = high ? Math.PI / 2 : Math.min(1, Math.sqrt(Math.max(0, height - 500) / 90_000)) * 1.4
      const vector = up.map((value, k) => value * Math.cos(lean) + along[k] * Math.sin(lean)) as Vec3
      send({ type: 'set-attitude-target', id: 'craft', target: { kind: 'seek-forward', vector } })
      send({ type: 'set-throttle', id: 'craft', value: high && height < 185_000 ? 0 : 1 })
      if (!staged && (controls?.fuelMass ?? Infinity) <= 30_001) {
        send({ type: 'stage', id: 'craft' })
        staged = true
      }
      send({ type: 'advance', targetTime: t, bodyCurves: [earth] })
      const nose = mat3MulVec(mat3FromQuaternion(now.controls!.orientation), [0, 0, 1])
      const off = Math.acos(Math.min(1, nose[0] * vector[0] + nose[1] * vector[1] + nose[2] * vector[2])) * 180 / Math.PI
      if (height > 1000 && height < 60_000) seen.off = Math.max(seen.off, off)
      seen.pressed = Math.max(seen.pressed, Math.hypot(...(controls?.aeroForceWorld ?? [0, 0, 0])))
    }
    return seen
  }

  it('has a table for each stage, with less drag after each staging', () => {
    expect([...tables.keys()]).toEqual([0, 1, 2])
    expect(fly(1, 0, 0.5).drag).toBeLessThan(fly(0, 0, 0.5).drag / 2)
    expect(fly(2, 90, 0.5).drag).toBeLessThan(fly(1, 90, 0.5).drag / 2)
  })

  it('has the drag of a slim rocket: most near the speed of sound, and far more side on', () => {
    expect(fly(0, 0, 0.5).drag).toBeCloseTo(0.4, 1)
    expect(fly(0, 0, 1.1).drag / fly(0, 0, 0.5).drag).toBeGreaterThan(1.5)
    expect(fly(0, 90, 0.5).drag / fly(0, 0, 0.5).drag).toBeGreaterThan(10)
  })

  // The slow one is a game at 20 frames a second.
  it.each([1 / 60, 1 / 20])('reaches orbit and holds its heading, in steps of %f s', async (step) => {
    const [plain, measured] = [await climb(false, step), await climb(true, step)]
    expect(measured.perigee).toBeGreaterThan(150_000)
    expect(measured.fuel).toBeGreaterThan(2000)
    expect(measured.off).toBeLessThan(2)
    // The table was used: it pushes harder than the plain drag near the speed of sound.
    expect(measured.pressed).toBeGreaterThan(plain.pressed * 1.2)
  }, 30_000)

  // Losing it is part of the game: keep both, and do not make the controller cleverer to pass the second.
  it('without its strakes is easy to turn gently near the speed of sound, and easy to lose in a hard turn', async () => {
    expect(await turn(5, 1, false)).toBeLessThan(10)
    expect(await turn(60, 1, false)).toBeGreaterThan(60)
  }, 30_000)

  it('holds where the keys leave it, on SAS', async () => {
    const { now, send } = await board()
    send({ type: 'set-attitude-target', id: 'craft', target: { kind: 'damp' } })
    /** Degrees from straight up. */
    const tilt = () => Math.acos(-mat3MulVec(mat3FromQuaternion(now.controls!.orientation), [0, 0, 1])[0]) * 180 / Math.PI
    let [start, pressed, left, most] = [0, false, 0, 0]
    for (let step = 1; step < 70 * 60; step++) {
      send({ type: 'advance', targetTime: step / 60, bodyCurves: [earth] })
      if (step === 20 * 60) {
        start = tilt()
        pressed = true
        send({ type: 'set-attitude', id: 'craft', pitch: 0, yaw: 1e4, roll: 0 })
      } else if (pressed && tilt() > start + 10) {
        pressed = false
        send({ type: 'set-attitude', id: 'craft', pitch: 0, yaw: 0, roll: 0 })
      }
      if (step === 25 * 60) left = tilt()
      if (step > 25 * 60) most = Math.max(most, Math.abs(tilt() - left))
    }
    expect(left).toBeGreaterThan(8)
    expect(most).toBeLessThan(2)
  }, 30_000)

  it('survives that hard turn with its strakes', async () => {
    expect(await turn(60)).toBeLessThan(55)
  }, 30_000)

  it('without its strakes is lost sooner with its engines at a low control level', async () => {
    // At full level it stays under 10°, as above.
    expect(await turn(5, 0.25, false)).toBeGreaterThan(60)
  }, 30_000)
})
