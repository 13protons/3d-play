import { partDefsFor } from '../../data/partCatalog'
import { craftOf } from '../../data/__fixtures__/craftOf'
/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import earth from '../../../public/data/bodies/earth/manifest.json'
import moon from '../../../public/data/bodies/moon/manifest.json'
import ascent from '../../../public/data/scenarios/two-stage-ascent.json'
import { fromBodyFixed, toBodyFixed } from '../../sim/terrain/bodyFrame'
import { HeldGround } from '../../sim/terrain/contact'
import { faceToDirection, tileAt, tileKey } from '../../sim/terrain/cube'
import type { Ground } from '../../sim/terrain/ground'
import type { TerrainInterest, TerrainReply, TerrainRequest, TerrainTile } from '../../sim/terrain/messages'
import { TerrainServer } from '../../sim/terrain/server'
import { heightAt, tilePoint } from '../../sim/terrain/tile'
import type { TrajectoryCurve } from '../../sim/types'
import { forgetFarGround } from '../../sim/vehicle/terrainContact'
import { pauseSim, resumeSim, startSimWithScenario, stepSim, stopSim } from '../bridge'
import { closeContact, isGroundReady, lookAhead, openContact, type Craft } from '../contactGround'
import { useInputStore } from '../input'
import { closeTerrain, isGroundInTrouble, terrain } from '../terrain'
import { useMissionStore } from '../mission'
import { useTrajectoriesStore } from '../trajectories'

// Minutes of flight with three real workers: over a second each, and several on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

type Vec3 = [number, number, number]
type Message = { type: string; [key: string]: unknown }

const RADIUS = moon.physics.radius
/** Earth as a body without ground. */
const smoothEarth = { ...earth, terrain: undefined }
const GROUND = -1000
const FRAME = 1000 / 60
/** Milliseconds a message to or from the terrain worker takes, and a tile takes to build. */
const TRANSPORT_MS = 60
const BUILD_MS = 5

/** Level ground deep under the reference sphere, within loose bounds; or the real Moon. */
const real = vi.hoisted(() => ({ ground: false, level: 0 }))
vi.mock('../../sim/terrain/ground', async (original) => {
  const { openGround } = await original<typeof import('../../sim/terrain/ground')>()
  return {
    openGround: async (...args: Parameters<typeof openGround>): Promise<Ground> => real.ground ? openGround(...args) : {
      bodyId: args[0], version: 'level', radius: RADIUS, lowest: Math.min(-3000, real.level), highest: Math.max(4000, real.level),
      height: () => real.level, range: () => ({ min: real.level, max: real.level }),
      prepare: async () => {}, missing: () => [], fetch: async () => {}, models: [], detailBound: () => 0, largestOmitted: () => 0,
    },
  }
})

/** Counts the tiles whose distance is taken to hold or forget them. */
const looks = vi.hoisted(() => ({ count: 0 }))
vi.mock('../../sim/terrain/select', async (original) => {
  const select = await original<typeof import('../../sim/terrain/select')>()
  const distanceToTile: typeof select.distanceToTile = (...args) => {
    looks.count++
    return select.distanceToTile(...args)
  }
  return { ...select, distanceToTile }
})

/** How many times starting the terrain worker fails at once. */
let failures: number
/** Whether the terrain worker does anything; while false, requests and tiles pile up. */
let serving: boolean
/** Milliseconds between the bridge's frames. */
let frame: number
let workers: FakeWorker[]
let complaints: { mock: { calls: unknown[][] } }

/** Runs the real workers in this thread, behind a delay. */
class FakeWorker {
  readonly name: string
  readonly posted: Message[] = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  alive = true
  /** Whether replies wait. */
  stuck = false
  private readonly handler: Promise<(message: Message) => void>

  constructor(url: URL) {
    this.name = /sim\/(\w+)\/worker/.exec(url.href)![1]
    if (this.name === 'terrain' && failures-- > 0) throw new Error('No worker')
    workers.push(this)
    this.handler = this.name === 'terrain' ? Promise.resolve(this.terrain()) : this.module()
  }

  postMessage(message: Message) {
    this.posted.push(message)
    void this.handler.then((handle) => { handle(message) })
  }

  terminate() { this.alive = false }

  private reply(data: unknown, ms: number) {
    setTimeout(() => {
      if (!this.alive) return
      if (this.stuck) this.reply(data, FRAME)
      else this.onmessage?.({ data })
    }, ms)
  }

  private async module() {
    vi.resetModules()
    vi.stubGlobal('onmessage', null)
    await (this.name === 'orbital' ? import('../../sim/orbital/worker') : import('../../sim/vehicle/worker'))
    const handle = globalThis.onmessage as unknown as (event: { data: Message }) => void
    return (data: Message) => {
      vi.stubGlobal('postMessage', (reply: unknown) => this.reply(reply, 1))
      handle({ data })
    }
  }

  private terrain() {
    const server = new TerrainServer(async (path) => new Uint8Array(readFileSync(`public${path}`)).buffer,
      (reply: TerrainReply) => this.reply(reply, TRANSPORT_MS))
    const inbox: TerrainRequest[] = []
    let working = false
    const work = () => {
      if (!this.alive) return
      setTimeout(work, BUILD_MS)
      if (!serving) return
      for (const request of inbox.splice(0)) server.receive(request)
      if (working) return
      working = true
      void server.step().then(() => { working = false })
    }
    setTimeout(work, 0)
    return (message: Message) => { setTimeout(() => inbox.push(message as TerrainRequest), TRANSPORT_MS) }
  }
}

const worker = (name: string) => workers.findLast((one) => one.name === name && one.alive)!
const sent = (name: string, type: string) => worker(name).posted.filter((message) => message.type === type)
const advances = () => sent('orbital', 'advance').map((message) => message.targetTime as number)
const store = () => useTrajectoriesStore.getState()
const waiting = () => store().waitingForTerrain
const state = () => store().vehicleControls.craft?.surfaceState
const command = useInputStore.getState().push
/** Lets made-up time pass, and what runs on real threads or loads modules meanwhile. */
async function pass(ms: number) {
  for (let t = 0; t < ms; t += FRAME) {
    await vi.advanceTimersByTimeAsync(Math.min(FRAME, ms - t))
    if (real.ground) await new Promise((resolve) => { setImmediate(resolve) })
  }
}
const tilesSent = () => [...((sent('vehicle', 'init')[0].vehicles as { groundTiles: TerrainTile[] }[])[0].groundTiles), ...sent('vehicle', 'ground').flatMap((m) => m.tiles as TerrainTile[])]

const spin = { rotationPhase: 0.5, angularVelocity: moon.physics.angularVelocity, axialTilt: moon.physics.axialTilt }
const UP: Vec3 = [0.6, 0, 0.8]
const ALONG: Vec3 = [0.8, 0, -0.6]
const MOON_AT = 400_000_000

/** Body-fixed place of the craft now, and how far it is over the reference sphere. */
const craftAt = () => {
  const { p1, t1 } = store().curves.craft as TrajectoryCurve
  const moonAt = store().curves.moon.p1
  return toBodyFixed([p1[0] - moonAt[0], p1[1] - moonAt[1], p1[2] - moonAt[2]], spin, t1)
}
const altitude = () => Math.hypot(...craftAt()) - RADIUS

interface Start { height: number; climb?: number; across?: number; parentId?: string; powered?: boolean; another?: boolean; anotherHeight?: number; stretch?: number; up?: Vec3; along?: Vec3 }
/** Starts a craft at the Moon, `height` over the reference sphere; and `another` a quarter of the way round. */
function start({ height, climb = 0, across = 0, parentId = 'moon', powered = false, another = false, anotherHeight = height, stretch = 1, up = UP, along = ALONG }: Start) {
  const { parts: all, resources } = craftOf(ascent)
  const partDefs = structuredClone(partDefsFor(all))
  // The heights asked for below are worked out for the rocket without its strakes.
  const parts = all.filter(({ defId }) => defId !== 'strake')
  for (const part of parts) part.localPosition[2] *= stretch
  for (const [, def] of partDefs) def.render!.length! *= stretch
  return startSimWithScenario({
    bodies: {
      ...(parentId === 'earth' && { earth: { position: { sector: [0, 0, 0], local: [0, 0, 0] }, velocity: [0, 0, 0] } }),
      moon: { position: { sector: [0, 0, 0], local: [MOON_AT, 0, 0] }, velocity: [0, 0, 0], rotationPhase: spin.rotationPhase },
    },
    vehicles: [['craft', up, along, height] as const, ...(another ? [['another', along, up, anotherHeight] as const] : [])].map(([id, up, along, height]) => ({
      id, name: id, parentId, mesh: '',
      position: { sector: [0, 0, 0], local: up.map((value, i) => value * (RADIUS + height) + (i ? 0 : MOON_AT)) },
      velocity: up.map((value, i) => value * climb + along[i] * across),
      ...(powered && structuredClone({ parts, partDefs, resources })),
    })),
  } as unknown as Parameters<typeof startSimWithScenario>[0])
}
/** Resolves once it runs; module loading takes real time, which `waitFor` lets pass along with made-up time. */
async function running(done: Promise<boolean>) {
  let result: boolean | undefined
  void done.then((value) => { result = value })
  await vi.waitFor(async () => {
    await pass(FRAME)
    if (result === undefined) throw new Error('Not started')
  }, { timeout: 30_000, interval: 1 })
  return result
}
async function started(options: Start) {
  expect(await running(start(options))).toBe(true)
  await vi.waitFor(async () => {
    await pass(FRAME)
    if (!state()) throw new Error('No word from the vehicle worker')
  }, { timeout: 5000, interval: 1 })
}
/** Lets time pass until something holds, for so many seconds at most. */
async function until(holds: () => boolean, seconds = 60) {
  for (let t = 0; t < seconds * 1000 && !holds(); t += FRAME) await pass(FRAME)
  expect(holds()).toBe(true)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  real.ground = false
  real.level = GROUND
  serving = true
  frame = FRAME
  failures = 0
  workers = []
  complaints = vi.spyOn(console, 'error')
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => setTimeout(() => callback(performance.now()), frame))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  vi.stubGlobal('fetch', async (url: string) => {
    const body = ({ earth: smoothEarth, moon } as Record<string, object>)[/bodies\/(\w+)\/manifest/.exec(url)?.[1] ?? '']
    return { ok: !!body, headers: new Headers({ 'content-type': 'application/json' }), json: async () => structuredClone(body) }
  })
})
afterEach(() => {
  stopSim()
  closeTerrain()
  for (const one of workers) one.alive = false
  // The vehicle worker says so when it lacks the finest ground.
  const said = complaints.mock.calls.flat()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
  expect(said).toEqual([])
})

describe('starting at a body with ground', () => {
  it('hands the worker its bounds and the finest ground, and stands the craft on it', async () => {
    await started({ height: 0 })
    const init = sent('vehicle', 'init')[0]
    expect(init.bodyGround).toEqual([['moon', spin.rotationPhase, spin.axialTilt, -3000, 4000]])
    const at = toBodyFixed(UP, spin, 0)
    expect((init.vehicles as { groundTiles: TerrainTile[] }[])[0].groundTiles.map(({ id }) => tileKey(id, ''))).toContain(tileKey(tileAt('moon', at, 16), ''))
    expect(state()).toBe('landed')
    expect(altitude()).toBeCloseTo(GROUND, 1)
  })

  it.each([9000, 6000, -6000, -9000])('stands a craft from the reference sphere on ground at %i m', async (level) => {
    real.level = level
    await started({ height: 0, powered: true })
    await pass(3000)
    expect(state()).toBe('landed')
    expect(waiting()).toBe(false)
    expect(advances().at(-1)).toBeGreaterThan(2.8)
    expect(altitude() - store().vehicleControls.craft.groundClearance!).toBeCloseTo(level, 1)
  })

  it.each([-6000, -9000])('starts a craft in flight high over ground at %i m, and lets it come down', async (level) => {
    real.level = level
    await started({ height: 500, climb: -400, across: 100 })
    expect(state()).toBe('flying')
    let waited = false
    await until(() => {
      waited ||= waiting()
      return state() === 'crashed'
    }, 30)
    expect(waited).toBe(false)
    expect(altitude()).toBeCloseTo(level, 0)
  })

  it('shows that it waits when the terrain worker does not answer, and starts nothing once stopped', async () => {
    serving = false
    const done = start({ height: 0 })
    await vi.waitFor(async () => { await pass(FRAME); if (!waiting()) throw new Error('Not waiting') }, { timeout: 5000, interval: 1 })
    await pass(20_000)
    expect(waiting()).toBe(true)
    expect(worker('vehicle')).toBeUndefined()
    stopSim()
    expect(waiting()).toBe(false)
    serving = true
    expect(await running(done)).toBe(false)
    expect(worker('vehicle')).toBeUndefined()
    expect(waiting()).toBe(false)
  })

  it('goes on when a screen that goes away closes the terrain worker', async () => {
    serving = false
    const done = start({ height: 0 })
    await vi.waitFor(async () => { await pass(FRAME); if (!waiting()) throw new Error('Not waiting') }, { timeout: 5000, interval: 1 })
    closeTerrain()
    serving = true
    expect(await running(done)).toBe(true)
  })

  it('leaves the page alive between tries when the terrain worker cannot be started', async () => {
    failures = 1000
    void start({ height: 0 })
    await vi.waitFor(async () => { await pass(FRAME); if (!waiting()) throw new Error('Not waiting') }, { timeout: 5000, interval: 1 })
    await pass(1000)
    expect(failures).toBeGreaterThan(950)
    expect(isGroundInTrouble()).toBe(true)
    stopSim()
    await pass(1000)
    const { length } = workers
    await pass(1000)
    expect(workers).toHaveLength(length)
  })

  it('starts no terrain worker without a body that has ground', async () => {
    expect(await running(startSimWithScenario({
      bodies: { earth: { position: { sector: [0, 0, 0], local: [0, 0, 0] }, velocity: [0, 0, 0] } },
      vehicles: [{ id: 'craft', name: 'Craft', parentId: 'earth', mesh: '', position: { sector: [7, 0, 0], local: [0, 0, 0] }, velocity: [0, 0, 7500] }],
    }))).toBe(true)
    await pass(500)
    expect(workers.map(({ name }) => name)).toEqual(['orbital', 'vehicle'])
    expect(sent('vehicle', 'init')[0]).not.toHaveProperty('bodyGround')
  })
})

it('stops the clock and says so when the vehicle worker fails', async () => {
  await started({ height: 100_000, across: 1650 })
  worker('vehicle').onerror!({ message: 'broken' })
  expect(complaints.mock.calls.splice(0).flat()).toContain('broken')
  expect(store().flightFailed).toBe(true)
  const [time, count] = [store().getSimTime(), advances().length]
  await pass(1000)
  resumeSim()
  await pass(1000)
  expect(store().getSimTime()).toBe(time)
  expect(advances()).toHaveLength(count)
  stopSim({ preserveScene: true })
  expect(store().flightFailed).toBe(false)
})

describe('waiting for ground', () => {
  /** Low over ground that stops coming. */
  async function runOut() {
    await started({ height: GROUND + 300, across: 400 })
    serving = false
    await until(waiting)
  }

  it('holds the clock while ground is missing, tells no worker to advance, then continues without a jump', async () => {
    await runOut()
    await pass(2 * FRAME)
    const count = advances().length
    const vehicleCount = sent('vehicle', 'advance').length
    const time = store().getSimTime()
    expect(time).toBeCloseTo(advances().at(-1)!, 9)
    await pass(3000)
    expect(advances()).toHaveLength(count)
    expect(sent('vehicle', 'advance')).toHaveLength(vehicleCount)
    expect(store().getSimTime()).toBe(time)

    serving = true
    await until(() => !waiting())
    let shown = time
    for (let i = 0; i < 20; i++) {
      const next = store().getSimTime()
      expect(next - shown).toBeLessThan(3 * FRAME / 1000)
      shown = next
      await pass(FRAME)
    }
    expect(advances()[count] - advances()[count - 1]).toBeLessThan(1.5 * FRAME / 1000)
    expect(shown).toBeGreaterThan(time)
  })

  it.each(['before', 'after'])('can be paused meanwhile, and resumed %s the ground comes', async (order) => {
    await runOut()
    await pass(2 * FRAME)
    const time = store().getSimTime()
    pauseSim()
    await pass(500)
    if (order === 'before') {
      resumeSim()
      await pass(500)
      expect(store().getSimTime()).toBe(time)
      serving = true
      await until(() => !waiting())
    } else {
      serving = true
      await until(() => !waiting())
      await pass(500)
      expect(store().getSimTime()).toBe(time)
      resumeSim()
    }
    expect(store().getSimTime() - time).toBeLessThan(0.1)
    await pass(200)
    expect(store().getSimTime()).toBeGreaterThan(time)
  })

  it('does not wait in orbit', async () => {
    await started({ height: 100_000, across: 1650 })
    serving = false
    const time = advances().at(-1)!
    await pass(2000)
    expect(advances().at(-1)! - time).toBeGreaterThan(1.9)
    expect(waiting()).toBe(false)
  })

  it('does not wait at a body without ground, though the terrain worker never answers', async () => {
    // Loads the modules, which takes made-up time too.
    await started({ height: 100_000, across: 1650 })
    stopSim()
    closeTerrain()
    serving = false
    const from = performance.now()
    const seen: boolean[] = []
    const off = useTrajectoriesStore.subscribe(({ waitingForTerrain }) => seen.push(waitingForTerrain))
    expect(await running(startSimWithScenario({
      bodies: {
        earth: { position: { sector: [0, 0, 0], local: [0, 0, 0] }, velocity: [0, 0, 0] },
        moon: { position: { sector: [0, 0, 0], local: [MOON_AT, 0, 0] }, velocity: [0, 0, 0] },
      },
      vehicles: [{ id: 'craft', name: 'Craft', parentId: 'earth', mesh: '', position: { sector: [0, 0, 0], local: [-6_371_000, 0, 0] }, velocity: [0, 0, 0] }],
    }))).toBe(true)
    // Nor does it start later.
    expect(performance.now() - from).toBeLessThan(500)
    await pass(2000)
    off()
    expect(advances().at(-1)).toBeGreaterThan(1.8)
    expect(seen).not.toContain(true)
    // The worker gets bounds that surely hold, or it would take the Moon for a smooth ball all run long.
    const [[, , , lowest, highest]] = sent('vehicle', 'init')[0].bodyGround as number[][]
    expect(lowest).toBeLessThan(-100_000)
    expect(highest).toBeGreaterThan(100_000)
  })

  it('leaves nothing behind when stopped while waiting', async () => {
    await started({ height: GROUND + 300, across: 400 })
    // A target that waits for the vehicle worker must not reach the next run's.
    worker('vehicle').stuck = true
    await pass(200)
    serving = false
    await until(waiting)
    const line = worker('terrain')
    stopSim({ preserveScene: true })
    expect(waiting()).toBe(false)
    expect(line.posted.at(-1)).toMatchObject({ type: 'cancel', id: 'contact:craft' })
    expect(workers.filter(({ alive }) => alive)).toEqual([line])
    const { length } = line.posted
    await pass(1000)
    expect(line.posted).toHaveLength(length)

    serving = true
    await started({ height: GROUND + 300, across: 400 })
    await pass(200)
    expect(sent('vehicle', 'advance')[0].targetTime).toBeLessThan(0.1)
    expect(waiting()).toBe(false)
  })

  it('goes on, if slowly, along a path so fast and shallow that its ground is more than may be held', async () => {
    await started({ height: GROUND + 40, across: 1200, climb: -15 })
    await until(() => state() === 'crashed', 40)
    expect(altitude()).toBeCloseTo(GROUND, 0)
  })

  it('waits before an editor step too, and then takes all of it', async () => {
    await started({ height: GROUND + 300, across: 400 })
    serving = false
    pauseSim()
    await pass(100)
    const time = store().getSimTime()
    // Past where it hits the ground.
    stepSim(25)
    await pass(1000)
    expect(waiting()).toBe(true)
    serving = true
    await until(() => Math.abs(store().getSimTime() - time - 25) < 1e-6)
    await pass(1000)
    expect(store().getSimTime() - time).toBeCloseTo(25, 6)
    expect(waiting()).toBe(false)
  })
})

describe('what the music goes by', () => {
  it('tells a craft too weak to lift off from one that flies', async () => {
    await started({ height: 0, powered: true })
    command({ type: 'set-throttle', value: 0.01, simTime: 0 })
    await until(() => state() === 'flying', 5)
    await pass(200)
    expect(store().vehicleControls.craft.heldUp).toBe(true)
    command({ type: 'set-throttle', value: 1, simTime: 0 })
    await until(() => !store().vehicleControls.craft.heldUp, 10)
    expect(state()).toBe('flying')
  })

  it('knows how high the air goes', async () => {
    await started({ height: 1_000_000, across: 1300, parentId: 'earth' })
    expect(store().bodies.earth.airHeight).toBe(120_000)
    expect(store().bodies.moon.airHeight).toBeUndefined()
  })
})

describe('warp near ground', () => {
  it.each([100, 1000])('keeps %ix in a high orbit after full thrust', async (rate) => {
    await started({ height: 250_000, across: 1570, powered: true })
    command({ type: 'set-throttle', value: 1, simTime: 0 })
    await pass(500)
    expect(store().vehicleControls.craft.throttle).toBe(1)
    command({ type: 'set-warp', rate, simTime: 0 })
    for (let i = 0; i < 30; i++) {
      await pass(FRAME)
      expect(waiting()).toBe(false)
      if (i > 1) expect(store().warpRate).toBe(rate)
    }
  })

  it('drops to 1x where ground does not keep up', async () => {
    await started({ height: GROUND + 300, across: 400 })
    command({ type: 'set-warp', rate: 10, simTime: 0 })
    serving = false
    await pass(2 * FRAME)
    expect(store().warpRate).toBe(10)
    await until(waiting)
    expect(store().warpRate).toBe(1)
  })

  it('leaves a running engine alone when asked for the speed it has', async () => {
    await started({ height: 250_000, across: 1570, powered: true })
    command({ type: 'set-warp', rate: 10, simTime: 0 })
    await pass(200)
    command({ type: 'set-throttle', value: 0.5, simTime: 0 })
    await pass(200)
    command({ type: 'set-warp', rate: 10, simTime: 0 })
    await pass(200)
    expect([store().warpRate, store().vehicleControls.craft.throttle]).toEqual([10, 0.5])
  })

  it('ends an automatic warp when asked for the speed it has', async () => {
    await started({ height: 250_000, across: 1570 })
    command({ type: 'warp-to', targetTime: 60, simTime: 0 })
    await pass(200)
    const rate = store().warpRate
    expect(rate).toBeGreaterThan(1)
    command({ type: 'set-warp', rate, simTime: 0 })
    await until(() => store().getSimTime() > 65)
    expect(store().warpRate).toBe(rate)
  })

  it('takes an automatic warp to its end', async () => {
    await started({ height: GROUND + 3000, across: 1000 })
    command({ type: 'warp-to', targetTime: 25, simTime: 0 })
    await pass(100)
    serving = false
    await until(waiting)
    serving = true
    await until(() => store().getSimTime() >= 25, 40)
    expect(store().warpRate).toBe(1)
  })
})

/** Where coarse tiles meet, so that the finest ground takes the most tiles; body-fixed. */
const CORNERS: [string, Vec3][] = [
  ['a face centre', [1, 0, 0]],
  ['a pole', [0, 1, 0]],
  ['a cube corner', [Math.sqrt(1 / 3), Math.sqrt(1 / 3), Math.sqrt(1 / 3)]],
  ['a level-3 corner', faceToDirection('pz', 0.25, -0.25)],
]
/** Two directions along the ground. */
function aside([x, y, z]: Vec3): [Vec3, Vec3] {
  const length = Math.hypot(x, y - 0.3, z + 0.7)
  const [a, b, c] = [x / length, (y - 0.3) / length, (z + 0.7) / length]
  const cross = (u: Vec3, v: Vec3): Vec3 => {
    const w: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    return w.map((value) => value / Math.hypot(...w)) as Vec3
  }
  const east = cross([a, b, c], [x, y, z])
  return [east, cross([x, y, z], east)]
}
const beside = (at: Vec3, east: number, north: number) => {
  const [a, b] = aside(at)
  const moved = at.map((value, i) => value + (a[i] * east + b[i] * north) / RADIUS) as Vec3
  return moved.map((value) => value / Math.hypot(...moved)) as Vec3
}

describe.each(CORNERS)('on the real Moon at %s', (_name, corner) => {
  beforeEach(() => { real.ground = true })

  it('has all the ground a parked craft needs', async () => {
    await running(openContact([{ id: 'moon', gm: 4.9e12, radius: RADIUS, spin }], ['moon'], () => true).then(() => true))
    const lacking: string[] = []
    for (const [east, north] of [[0, 0], [30, 0], [-20, 45], [60, -50]]) {
      for (const clearance of [5, 12, 40]) {
        const up = beside(corner, east, north)
        let ready = false
        for (let t = 0; t < 4000 && !ready; t += FRAME) {
          const tile = terrain().under('moon', up)
          const over = RADIUS + (tile ? heightAt(tile, up) : 0) + clearance
          const position = fromBodyFixed(up.map((value) => value * over) as Vec3, spin, 0)
          const parked: Craft = { bodyId: 'moon', time: 0, position, velocity: [0, 0, 0], acceleration: [0, 0, 0], maxAcceleration: 0, clearance, flying: false }
          lookAhead('craft', parked)
          await pass(FRAME)
          ready = tile?.id.lod === 16 && isGroundReady('craft', parked, 0.1)
        }
        if (!ready) lacking.push(`${clearance} m high, ${east} ${north} m beside`)
      }
    }
    closeContact()
    expect(lacking).toEqual([])
  }, 60_000)

  it.each([5, 12, 40])('starts a craft %i m high at its centre', async (clearance) => {
    for (const [east, north] of [[0, 0], [-20, 45]]) {
      await started({ height: 0, powered: true, stretch: (clearance - 2.4) / 8.625, up: fromBodyFixed(beside(corner, east, north), spin, 0) })
      expect(store().vehicleControls.craft.groundClearance).toBeCloseTo(clearance, 6)
      expect(state()).toBe('landed')
      stopSim()
    }
  }, 60_000)
})

describe('after an Earth start', () => {
  it('opens the ground of the Moon only once a craft is there', async () => {
    await started({ height: 100_000, across: 1600, parentId: 'earth' })
    const asked = () => workers.flatMap((one) => one.posted).filter(({ type, bodyId }) => type === 'describe' && bodyId === 'moon').length
    expect(asked()).toBe(0)
    await until(() => store().vehicles.craft.parentId === 'moon')
    await pass(1000)
    expect(asked()).toBe(1)
    // For the one step it flew before it was known to be at the Moon.
    complaints.mock.calls.splice(0)
  })

  it('lands on the very lowest ground, though the bounds of the Moon come late', async () => {
    real.level = -3000
    serving = false
    await started({ height: -2990, parentId: 'earth' })
    await pass(2000)
    expect([waiting(), state()]).toEqual([true, 'flying'])
    // For the one step it flew before it was known to be at the Moon.
    expect(complaints.mock.calls.splice(0)).toHaveLength(1)
    serving = true
    const states = new Set<string>()
    await until(() => !!states.add(state()).has('landed'))
    expect([...states]).toEqual(['flying', 'landed'])
    expect(altitude()).toBeCloseTo(-3000, 1)
  })

  it.each([25_000, 50_000])('keeps 1000x for a Moon orbit at %i m over high ground, at 30 frames a second', async (height) => {
    real.level = 8000
    frame = 1000 / 30
    // Held while the Moon's bounds come, as on the days of flight that a craft would take to get there.
    const across = Math.sqrt(moon.physics.gm / (RADIUS + height))
    expect(await running(start({ height, across, parentId: 'earth' }).then((value) => { pauseSim(); return value }))).toBe(true)
    await pass(1000)
    resumeSim()
    await vi.waitFor(async () => {
      await pass(FRAME)
      if (store().vehicles.craft.parentId !== 'moon') throw new Error('Not at the Moon')
    }, { timeout: 5000, interval: 1 })
    await pass(1000)
    // For the one step it flew before it was known to be at the Moon.
    expect(complaints.mock.calls.splice(0)).toHaveLength(1)
    command({ type: 'set-warp', rate: 1000, simTime: 0 })
    await pass(100)
    const from = advances().at(-1)!
    let refused = 0
    await until(() => {
      if (waiting() || store().warpRate !== 1000) refused++
      return refused > 0 || advances().at(-1)! - from > 6600
    }, 20)
    expect(refused).toBe(0)
    expect(altitude()).toBeGreaterThan(height - 2000)
  })
})

describe('with two craft', () => {
  const states = () => ['craft', 'another'].map((id) => store().vehicleControls[id].surfaceState)

  it('commands go to the craft of the player, the first unless another is named', async () => {
    await started({ height: 0, powered: true, another: true })
    // Each on ground of its own.
    expect(states()).toEqual(['landed', 'landed'])
    expect(store().playerVehicleId).toBe('craft')
    command({ type: 'set-throttle', value: 1, simTime: 0 })
    await pass(1000)
    expect(states()).toEqual(['flying', 'landed'])

    useTrajectoriesStore.setState({ playerVehicleId: 'another' })
    command({ type: 'set-throttle', value: 0.9, simTime: 0 })
    await pass(1000)
    expect(states()).toEqual(['flying', 'flying'])
    expect(store().vehicleControls).toMatchObject({ craft: { throttle: 1 }, another: { throttle: 0.9 } })
    expect(waiting()).toBe(false)
  })

  it('the clock waits for the ground of the player, and that of both is gone after a stop', async () => {
    await started({ height: 20_000, across: 1600, another: true })
    command({ type: 'set-warp', rate: 1000, simTime: 0 })
    await pass(500)
    serving = false
    await until(waiting)
    serving = true
    await until(() => !waiting())
    const line = worker('terrain')
    stopSim()
    expect(line.posted.filter(({ type }) => type === 'cancel').slice(-2).map(({ id }) => id)).toEqual(['contact:craft', 'contact:another'])
  })

  it('another craft low over missing ground neither stops the clock nor slows warp', async () => {
    await started({ height: 2_000_000, another: true, anotherHeight: 5000 })
    serving = false
    command({ type: 'set-warp', rate: 1000, simTime: 0 })
    const from = advances().at(-1)!
    let waited = false
    for (let t = 0; t < 300; t += FRAME) {
      await pass(FRAME)
      waited ||= waiting()
    }
    expect(waited).toBe(false)
    expect(store().warpRate).toBe(1000)
    expect(advances().at(-1)! - from).toBeGreaterThan(200)
    // It fell through, and is put on the ground once that comes.
    expect(states()).toEqual(['flying', 'crashed'])
    serving = true
    command({ type: 'set-warp', rate: 1, simTime: 0 })
    const height = () => {
      const [at, moonAt] = [store().curves.another.p1, store().curves.moon.p1]
      return Math.hypot(at[0] - moonAt[0], at[1] - moonAt[1], at[2] - moonAt[2]) - RADIUS
    }
    await until(() => Math.abs(height() - GROUND) < 1)
  })

  it.each(['craft', 'another'])('the ground of %s is built first while the player flies it', async (player) => {
    await started({ height: GROUND + 7, across: 1681, another: true })
    useTrajectoriesStore.setState({ playerVehicleId: player })
    await pass(1000)
    const last = Object.fromEntries(sent('terrain', 'interest').map(({ interest }) => {
      const { id, last } = interest as TerrainInterest
      return [id, last]
    }))
    expect(last).toEqual({ 'contact:craft': player !== 'craft', 'contact:another': player !== 'another' })
  })

  it('only the one of the player drops warp at another body, and counts for the mission', async () => {
    await started({ height: 2_000_000, another: true })
    useMissionStore.getState().start({ title: '', landOn: 'moon' })
    command({ type: 'set-warp', rate: 1000, simTime: 0 })
    await pass(100)
    const says = (id: string, change: object) =>
      worker('vehicle').onmessage!({ data: { ...store().vehicleControls[id], type: 'vehicle-controls', id, parentId: 'moon', ...change } })
    says('another', { parentId: 'earth' })
    expect(store().vehicles.another.parentId).toBe('earth')
    expect(store().warpRate).toBe(1000)
    says('craft', { parentId: 'earth' })
    expect(store().warpRate).toBe(1)
    says('another', { surfaceState: 'crashed' })
    expect(useMissionStore.getState().status).toBe('active')
    says('craft', { surfaceState: 'crashed' })
    expect(useMissionStore.getState().status).toBe('failed')
  })
})

it('the terrain server builds the ground of the player, then the view, then that of other craft', async () => {
  const ups: Record<string, Vec3> = { other: [1, 0, 0], view: [0, 1, 0], player: [0, 0, 1] }
  const finest: string[] = []
  const server = new TerrainServer(async (path) => new Uint8Array(readFileSync(`public${path}`)).buffer, (reply) => {
    if (reply.type !== 'tile' || reply.tile.id.lod < 16) return
    const [x, y] = tilePoint(reply.tile.id, 0, 0)
    finest.push(x > 0.9 ? 'other' : y > 0.9 ? 'view' : 'player')
  })
  for (const [id, up] of Object.entries(ups)) {
    server.receive({ type: 'interest', interest: {
      id, revision: 1, bodyId: 'moon', eye: up.map((value) => value * (RADIUS + GROUND)) as Vec3, path: [],
      maxErrorRadians: 0.1, finestWithin: 60, maxTiles: 400, cullBeyondHorizon: id === 'view', last: id === 'other',
    } })
  }
  while (await server.step());
  expect(finest.filter((id, i) => id !== finest[i - 1])).toEqual(['player', 'view', 'other'])
})

describe('the ground asked for', () => {
  it.each(CORNERS)('is there for a low flight over %s', async (_name, corner) => {
    // Comes over it some 20 m up, 10 s from now, and is down a second later.
    const turn = 1000 / RADIUS
    const [east] = aside(corner)
    const up = corner.map((value, i) => value * Math.cos(turn) - east[i] * Math.sin(turn)) as Vec3
    const along = corner.map((value, i) => value * Math.sin(turn) + east[i] * Math.cos(turn)) as Vec3
    await started({ height: GROUND + 100, across: 100, up: fromBodyFixed(up, spin, 0), along: fromBodyFixed(along, spin, 0) })
    let waited = false
    await until(() => {
      waited ||= waiting()
      return state() === 'crashed'
    }, 20)
    expect(waited).toBe(false)
    expect(altitude()).toBeCloseTo(GROUND, 0)
  })

  it('is forgotten soon behind a low, fast flight', async () => {
    await running(openContact([{ id: 'moon', gm: 4.9e12, radius: RADIUS, spin }], ['moon'], () => true).then(() => true))
    let most = 0
    const over = RADIUS + GROUND + 40
    for (let t = 0; t < 30_000; t += FRAME) {
      const angle = 1700 * t / 1000 / over
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
      const position = UP.map((value, i) => (value * cos + ALONG[i] * sin) * over) as Vec3
      const velocity = UP.map((value, i) => (ALONG[i] * cos - value * sin) * 1700) as Vec3
      looks.count = 0
      lookAhead('craft', { bodyId: 'moon', time: 0, position, velocity, acceleration: [0, 0, 0], maxAcceleration: 0, clearance: 5, flying: true })
      // Each costs about a third of a microsecond.
      if (t > 500) most = Math.max(most, looks.count)
      await pass(FRAME)
    }
    expect(most).toBeLessThan(3000)
  })

  it('moves contact to the Moon at the crossing', async () => {
    // Real crossings are tens of thousands of km up; here just over the loosest bounds, which the worker has for a far body.
    await started({ height: 1_000_000, across: 1300, parentId: 'earth' })
    await pass(2000)
    expect(store().vehicles.craft.parentId).toBe('moon')
    expect(sent('terrain', 'interest').at(-1)!.interest).toMatchObject({ id: 'contact:craft', bodyId: 'moon' })
    expect(tilesSent().length).toBeGreaterThan(0)
  })

  it('gives the worker tiles that were here before, and none twice', async () => {
    // Asked for by a view, so contact hears of them from no new tile.
    const eye = toBodyFixed(UP.map((value) => value * (RADIUS + GROUND + 50)) as Vec3, spin, 0)
    terrain().want({ id: 'view', bodyId: 'moon', eye, path: [], maxErrorRadians: 0.001, finestWithin: 150, maxTiles: 400, cullBeyondHorizon: true })
    await vi.waitFor(async () => {
      await pass(FRAME)
      if (terrain().under('moon', eye)?.id.lod !== 16) throw new Error('Not here')
    }, { timeout: 10_000, interval: 1 })
    const here = terrain().under('moon', eye)!.key
    await started({ height: GROUND + 300, across: 400 })
    await pass(2000)
    const keys = tilesSent().map(({ key }) => key)
    expect(keys).toContain(here)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('has ground around a parked craft, so that it can lift off without a wait', async () => {
    await started({ height: 0, powered: true })
    await pass(1000)
    expect(state()).toBe('landed')
    expect(waiting()).toBe(false)
    const parked = altitude()
    serving = false
    command({ type: 'set-throttle', value: 1, simTime: 0 })
    let waited = false
    for (let i = 0; i < 120; i++) {
      await pass(FRAME)
      waited ||= waiting()
    }
    expect(waited).toBe(false)
    expect(altitude()).toBeGreaterThan(parked + 5)
  })

  it.each([1, 10])('has the finest contact ground 5 s before a 2.5 km/s impact, at %ix', async (rate) => {
    await started({ height: 120_000, climb: -2500 })
    command({ type: 'set-warp', rate, simTime: 0 })
    let finest: number | null = null
    let waited = false
    await until(() => {
      waited ||= waiting()
      if (finest === null && terrain().under('moon', craftAt())?.id.lod === 16) finest = (altitude() - GROUND) / 2500
      return state() === 'crashed'
    })
    expect(finest).toBeGreaterThan(5)
    expect(waited).toBe(false)
    expect(altitude()).toBeCloseTo(GROUND, 0)
  }, 30_000)

  it.each([5, 40, 100])('has the finest ground as far aside as a craft %i m high needs, wherever in a tile it is', async (clearance) => {
    await running(openContact([{ id: 'moon', gm: 4.9e12, radius: RADIUS, spin }], ['moon'], () => true).then(() => true))
    for (let i = 0; i < 12; i++) {
      const at = UP.map((value, k) => (value + ALONG[k] * i * 7.3 / RADIUS) * (RADIUS + GROUND + clearance)) as Vec3
      const parked: Craft = { bodyId: 'moon', time: 0, position: at, velocity: [0, 0, 0], acceleration: [0, 0, 0], maxAcceleration: 0, clearance, flying: false }
      for (let t = 0; t < 3000 && !(t > 500 && isGroundReady('craft', parked, 0.1)); t += FRAME) {
        lookAhead('craft', parked)
        await pass(FRAME)
      }
      expect(isGroundReady('craft', parked, 0.1)).toBe(true)
    }
  })

  it('starts a craft far taller than any of ours on ground that is all there', async () => {
    await started({ height: 0, powered: true, stretch: 10 })
    expect(state()).toBe('landed')
    expect(store().vehicleControls.craft.groundClearance).toBeGreaterThan(80)
  })

  it('sends ground again to a worker that forgot it while the craft was away', async () => {
    await running(openContact([{ id: 'moon', gm: 4.9e12, radius: RADIUS, spin }], ['moon'], () => true).then(() => true))
    // Held and forgotten as the vehicle worker does it.
    const relief = { held: new HeldGround('moon', RADIUS, -3000, 4000), radius: RADIUS, lowest: -3000, spin }
    const over = (direction: Vec3) => direction.map((value) => value * (RADIUS + GROUND + 3)) as Vec3
    const craft: Craft = { bodyId: 'moon', time: 0, position: over(UP), velocity: [0, 0, 0], acceleration: [0, 0, 0], maxAcceleration: 0, clearance: 5, flying: true }
    const visit = async (position: Vec3) => {
      for (let i = 0; i < 300; i++) {
        for (const tile of lookAhead('craft', { ...craft, position })) relief.held.add(tile)
        forgetFarGround(relief, toBodyFixed(position, spin, 0))
        await pass(FRAME)
      }
      expect(isGroundReady('craft', { ...craft, position }, 0.1)).toBe(true)
    }
    const here = toBodyFixed(over(UP), spin, 0)
    await visit(over(UP))
    expect(relief.held.ready(here, here, 5)).toBe('held')
    await visit(over(ALONG))
    expect(relief.held.ready(here, here, 5)).toBe('missing')
    await visit(over(UP))
    expect(relief.held.ready(here, here, 5)).toBe('held')
  })

  it('lands on the real Moon at the height that is drawn', async () => {
    real.ground = true
    // Dropped from just over the ground, found by a start that is placed on it.
    await started({ height: 0 })
    expect(state()).toBe('landed')
    const ground = altitude()
    stopSim()
    await started({ height: ground + 12 })
    expect(state()).toBe('flying')
    await until(() => state() !== 'flying', 30)
    const tile = terrain().under('moon', craftAt())!
    expect(tile.id.lod).toBe(16)
    expect(altitude()).toBeCloseTo(heightAt(tile, craftAt()), 1)
  }, 60_000)
})
