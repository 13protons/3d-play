/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import earth from '../../../public/data/bodies/earth/manifest.json'
import moon from '../../../public/data/bodies/moon/manifest.json'
import ascent from '../../../public/data/scenarios/two-stage-ascent.json'
import { toBodyFixed } from '../../sim/terrain/bodyFrame'
import { HeldGround } from '../../sim/terrain/contact'
import { tileAt, tileKey } from '../../sim/terrain/cube'
import type { Ground } from '../../sim/terrain/ground'
import type { TerrainReply, TerrainRequest, TerrainTile } from '../../sim/terrain/messages'
import { TerrainServer } from '../../sim/terrain/server'
import { heightAt } from '../../sim/terrain/tile'
import type { TrajectoryCurve } from '../../sim/types'
import { forgetFarGround } from '../../sim/vehicle/terrainContact'
import { pauseSim, resumeSim, startSimWithScenario, stepSim, stopSim } from '../bridge'
import { isGroundReady, lookAhead, openContact, type Craft } from '../contactGround'
import { useInputStore } from '../input'
import { closeTerrain, terrain } from '../terrain'
import { useTrajectoriesStore } from '../trajectories'

// Minutes of flight with three real workers: over a second each, and several on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

type Vec3 = [number, number, number]
type Message = { type: string; [key: string]: unknown }

const RADIUS = moon.physics.radius
const GROUND = -1000
const FRAME = 1000 / 60
/** Milliseconds a message to or from the terrain worker takes, and a tile takes to build. */
const TRANSPORT_MS = 60
const BUILD_MS = 5

/** Level ground deep under the reference sphere, within loose bounds; or the real Moon. */
const real = vi.hoisted(() => ({ ground: false }))
vi.mock('../../sim/terrain/ground', async (original) => {
  const { openGround } = await original<typeof import('../../sim/terrain/ground')>()
  return {
    openGround: async (...args: Parameters<typeof openGround>): Promise<Ground> => real.ground ? openGround(...args) : {
      bodyId: args[0], version: 'level', radius: RADIUS, lowest: -3000, highest: 4000,
      height: () => GROUND, range: () => ({ min: GROUND, max: GROUND }),
      prepare: async () => {}, missing: () => [], fetch: async () => {}, detailBound: () => 0, largestOmitted: () => 0,
    },
  }
})

/** Whether the terrain worker does anything; while false, requests and tiles pile up. */
let serving: boolean
let workers: FakeWorker[]
let complaints: { mock: { calls: unknown[][] } }

/** Runs the real workers in this thread, behind a delay. */
class FakeWorker {
  readonly name: string
  readonly posted: Message[] = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  alive = true
  /** Whether replies wait. */
  stuck = false
  private readonly handler: Promise<(message: Message) => void>

  constructor(url: URL) {
    this.name = /sim\/(\w+)\/worker/.exec(url.href)![1]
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
const tilesSent = () => [...(sent('vehicle', 'init')[0].groundTiles as TerrainTile[]), ...sent('vehicle', 'ground').flatMap((m) => m.tiles as TerrainTile[])]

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

interface Start { height: number; climb?: number; across?: number; parentId?: string; powered?: boolean; stretch?: number }
/** Starts a craft at the Moon, `height` over the reference sphere. */
function start({ height, climb = 0, across = 0, parentId = 'moon', powered = false, stretch = 1 }: Start) {
  const { parts, partDefs, resources } = structuredClone(ascent.vehicles[0])
  for (const part of parts) part.localPosition[2] *= stretch
  return startSimWithScenario({
    bodies: {
      ...(parentId === 'earth' && { earth: { position: { sector: [0, 0, 0], local: [0, 0, 0] }, velocity: [0, 0, 0] } }),
      moon: { position: { sector: [0, 0, 0], local: [MOON_AT, 0, 0] }, velocity: [0, 0, 0], rotationPhase: spin.rotationPhase },
    },
    vehicles: [{
      id: 'craft', name: 'Craft', parentId, mesh: '',
      position: { sector: [0, 0, 0], local: UP.map((value, i) => value * (RADIUS + height) + (i ? 0 : MOON_AT)) },
      velocity: UP.map((value, i) => value * climb + ALONG[i] * across),
      ...(powered && { parts, partDefs, resources }),
    }],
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
  serving = true
  workers = []
  complaints = vi.spyOn(console, 'error')
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => setTimeout(() => callback(performance.now()), FRAME))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  vi.stubGlobal('fetch', async (url: string) => {
    const body = ({ earth, moon } as Record<string, object>)[/bodies\/(\w+)\/manifest/.exec(url)?.[1] ?? '']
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
    expect((init.groundTiles as TerrainTile[]).map(({ id }) => tileKey(id, ''))).toContain(tileKey(tileAt('moon', at, 16), ''))
    expect(state()).toBe('landed')
    expect(altitude()).toBeCloseTo(GROUND, 1)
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

  it('does not wait on Earth, though the terrain worker never answers', async () => {
    serving = false
    const seen: boolean[] = []
    const off = useTrajectoriesStore.subscribe(({ waitingForTerrain }) => seen.push(waitingForTerrain))
    expect(await running(startSimWithScenario({
      bodies: {
        earth: { position: { sector: [0, 0, 0], local: [0, 0, 0] }, velocity: [0, 0, 0] },
        moon: { position: { sector: [0, 0, 0], local: [MOON_AT, 0, 0] }, velocity: [0, 0, 0] },
      },
      vehicles: [{ id: 'craft', name: 'Craft', parentId: 'earth', mesh: '', position: { sector: [0, 0, 0], local: [-6_371_000, 0, 0] }, velocity: [0, 0, 0] }],
    }))).toBe(true)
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
    expect(line.posted.at(-1)).toMatchObject({ type: 'cancel', id: 'contact' })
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

describe('warp near ground', () => {
  it('drops to 1x where ground does not keep up', async () => {
    await started({ height: GROUND + 300, across: 400 })
    command({ type: 'set-warp', rate: 10, simTime: 0 })
    serving = false
    await pass(2 * FRAME)
    expect(store().warpRate).toBe(10)
    await until(waiting)
    expect(store().warpRate).toBe(1)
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

describe('the ground asked for', () => {
  it('moves contact to the Moon at the crossing', async () => {
    await started({ height: 100_000, across: 1650, parentId: 'earth' })
    await pass(2000)
    expect(store().vehicles.craft.parentId).toBe('moon')
    expect(sent('terrain', 'interest').at(-1)!.interest).toMatchObject({ id: 'contact', bodyId: 'moon' })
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
    await running(openContact([{ id: 'moon', gm: 4.9e12, radius: RADIUS, spin }], 'moon', () => true).then(() => true))
    for (let i = 0; i < 12; i++) {
      const at = UP.map((value, k) => (value + ALONG[k] * i * 7.3 / RADIUS) * (RADIUS + GROUND + clearance)) as Vec3
      const parked: Craft = { bodyId: 'moon', time: 0, position: at, velocity: [0, 0, 0], acceleration: [0, 0, 0], maxAcceleration: 0, clearance, flying: false }
      for (let t = 0; t < 3000 && !(t > 500 && isGroundReady(parked, 0.1)); t += FRAME) {
        lookAhead(parked)
        await pass(FRAME)
      }
      expect(isGroundReady(parked, 0.1)).toBe(true)
    }
  })

  it('starts a craft far taller than any of ours on ground that is all there', async () => {
    await started({ height: 0, powered: true, stretch: 26 })
    expect(state()).toBe('landed')
    expect(store().vehicleControls.craft.groundClearance).toBeGreaterThan(70)
  })

  it('sends ground again to a worker that forgot it while the craft was away', async () => {
    await running(openContact([{ id: 'moon', gm: 4.9e12, radius: RADIUS, spin }], 'moon', () => true).then(() => true))
    // Held and forgotten as the vehicle worker does it.
    const relief = { held: new HeldGround('moon', RADIUS, -3000, 4000), radius: RADIUS, spin }
    const over = (direction: Vec3) => direction.map((value) => value * (RADIUS + GROUND + 3)) as Vec3
    const craft: Craft = { bodyId: 'moon', time: 0, position: over(UP), velocity: [0, 0, 0], acceleration: [0, 0, 0], maxAcceleration: 0, clearance: 5, flying: true }
    const visit = async (position: Vec3) => {
      for (let i = 0; i < 300; i++) {
        for (const tile of lookAhead({ ...craft, position })) relief.held.add(tile)
        forgetFarGround(relief, toBodyFixed(position, spin, 0))
        await pass(FRAME)
      }
      expect(isGroundReady({ ...craft, position }, 0.1)).toBe(true)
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
