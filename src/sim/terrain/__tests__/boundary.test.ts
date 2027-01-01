/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import moon from '../../../../public/data/bodies/moon/manifest.json'
import { TerrainClient } from '../client'
import { tileAt, tileKey, tileParent } from '../cube'
import type { TileId, Vec3 } from '../cube'
import type { Ground } from '../ground'
import type { PlacedModel, TerrainInterest, TerrainReply, TerrainRequest, TerrainTile, TerrainTransport } from '../messages'
import { distanceToTile } from '../select'
import { TerrainServer } from '../server'

// Building real tiles is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

/** Decoding runs on real threads, which made-up time has to wait for. */
const decoding = vi.hoisted(() => new Set<Promise<unknown>>())
vi.mock('../ground', async (original) => {
  const real = await original<typeof import('../ground')>()
  const tracked = <T>(work: Promise<T>) => {
    const done: Promise<unknown> = work.then(() => {}, () => {}).then(() => { decoding.delete(done) })
    decoding.add(done)
    return work
  }
  return {
    ...real,
    openGround: (...args: Parameters<typeof real.openGround>) => tracked(real.openGround(...args).then((ground): Ground => ({
      ...ground, fetch: (path) => tracked(ground.fetch(path)),
    }))),
  }
})

const RADIUS = moon.physics.radius
const PIXEL = 7.47e-4
const BUILD_MS = 4
/** Tiles a client keeps here. */
const HELD = 1200
const HTML = new TextEncoder().encode('<!doctype html><title>Vite</title>').buffer

/** The Moon's maps with few craters, which are most of the work, and a smooth ball. */
const manifests: Record<string, object> = {
  moon: { ...moon, terrain: { ...moon.terrain, craters: { largest: 8192, smallest: 4096 } } },
  ball: { physics: { radius: 50_000 } },
}
/** What the files answer, and every path asked for with its time. */
let broken: (path: string) => boolean
let loads: { path: string; at: number }[]
const load = async (path: string): Promise<ArrayBuffer> => {
  loads.push({ path, at: Date.now() })
  if (broken(path)) return HTML
  const body = path.match(/bodies\/(\w+)\/manifest/)?.[1]
  return body ? new TextEncoder().encode(JSON.stringify(manifests[body])).buffer : new Uint8Array(readFileSync(`public${path}`)).buffer
}

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

/** What a message is after a trip as text. */
function overTheWire<T>(message: T): T {
  const text = JSON.stringify(message, (_, value: unknown) =>
    ArrayBuffer.isView(value) ? { array: value.constructor.name, bytes: Buffer.from(value.buffer).toString('base64') } : value)
  return JSON.parse(text, (_, value) => {
    if (!value?.array) return value
    const bytes = Uint8Array.from(Buffer.from(value.bytes, 'base64'))
    return value.array === 'Float32Array' ? new Float32Array(bytes.buffer) : bytes
  }) as T
}

/** Runs workers behind a slow line that delivers in any order. */
class Network {
  readonly replies: TerrainReply[] = []
  readonly requests: TerrainRequest[] = []
  connections = 0
  kill = () => {}
  private seed: number
  private readonly buildMs: number

  constructor(seed = 1, buildMs = BUILD_MS) {
    this.seed = seed
    this.buildMs = buildMs
  }

  private readonly later = (deliver: () => void) => {
    this.seed = (this.seed * 16807) % 2147483647
    setTimeout(deliver, (this.seed / 2147483647) * 200)
  }

  readonly connect = (): TerrainTransport => {
    let alive = true
    let running = false
    let onReply: (reply: TerrainReply) => void
    this.connections++
    const server = new TerrainServer(load, (reply) => {
      if (!alive) return
      this.replies.push(reply)
      const sent = overTheWire(reply)
      this.later(() => onReply(sent))
    })
    const work = async () => {
      if (running) return
      running = true
      while (alive && await server.step()) await wait(this.buildMs)
      running = false
    }
    return {
      post: (request) => {
        this.requests.push(request)
        const sent = overTheWire(request)
        this.later(() => {
          if (!alive) return
          server.receive(sent)
          void work()
        })
      },
      onReply: (handler) => { onReply = handler },
      onLost: (handler) => { this.kill = () => { alive = false; handler() } },
      close: () => { alive = false },
    }
  }

  tiles = () => this.replies.flatMap((reply) => reply.type === 'tile' ? [reply.tile.key] : [])
}

/** Lets made-up time pass, looking in after every tick. */
async function pass(ms: number, look = () => {}) {
  for (let t = 0; t < ms; t += 10) {
    while (decoding.size) await Promise.all(decoding)
    await vi.advanceTimersByTimeAsync(10)
    look()
  }
}

const unit = (v: Vec3) => v.map((value) => value / Math.hypot(...v)) as Vec3
const HERE = unit([0.3, 0.5, 0.81])
/** Height of the ground there. */
const GROUND = -1677
const EAST = unit([0.81, 0, -0.3])
const above = (toward: Vec3, height: number, radius = RADIUS) => unit(toward).map((value) => value * (radius + height)) as Vec3
/** A point this many metres east of HERE. */
const along = (meters: number, height: number, radius = RADIUS) =>
  above(HERE.map((value, i) => value * Math.cos(meters / radius) + EAST[i] * Math.sin(meters / radius)) as Vec3, height, radius)

type Interest = Omit<TerrainInterest, 'revision'>
const view = (eye: Vec3, changes: Partial<Interest> = {}): Interest => ({
  id: 'view', bodyId: 'moon', eye, path: [], maxErrorRadians: 1.5 * PIXEL, finestWithin: 150, maxTiles: 160, cullBeyondHorizon: true, ...changes,
})
const contact = (eye: Vec3, path: Interest['path'] = []) => view(eye, { id: 'contact', path, maxErrorRadians: 0.1, finestWithin: 20, cullBeyondHorizon: false })

const holds = (tile: { id: TileId }, at: Vec3) => tileKey(tileAt(tile.id.bodyId, at, tile.id.lod), '') === tileKey(tile.id, '')
/** Every spot round the point is under exactly one of the tiles. */
function expectWhole(tiles: TerrainTile[], eye: Vec3, radius = RADIUS) {
  const reach = Math.hypot(...eye) / radius - 1
  for (const spread of [0, 1e-5, 1e-3, reach]) {
    for (let turn = 0; turn < 6; turn++) {
      const at = unit(eye).map((value, i) => value + spread * Math.sin(turn * 2 + i * 1.7)) as Vec3
      expect(tiles.filter((tile) => holds(tile, at))).toHaveLength(1)
    }
  }
}

/** A client with a hand-held line. */
function byHand() {
  const posted: TerrainRequest[] = []
  let deliver: (reply: TerrainReply) => void = () => {}
  let lose = () => {}
  const client = new TerrainClient(() => ({
    post: (request) => posted.push(request), onReply: (handler) => { deliver = handler }, onLost: (handler) => { lose = handler }, close: () => {},
  }), HELD)
  return { client, posted, deliver: (reply: TerrainReply) => deliver(reply), lose: () => lose() }
}
const plain = (id: Partial<TileId>, version = 'v'): TerrainTile => {
  const full = { bodyId: 'moon', face: 'pz', lod: 2, x: 0, y: 0, ...id } as TileId
  return {
    key: tileKey(full, version), id: full, heights: new Float32Array(1), parentHeights: new Float32Array(1), materials: new Uint8Array(1),
    minHeight: 0, maxHeight: 0, heightError: 1, parentError: 1,
  }
}
const cover = (sequence: number, revision: number, tiles: TerrainTile[], id = 'view'): TerrainReply =>
  ({ type: 'cover', id, revision, sequence, tiles: tiles.map(({ key }) => key), maxErrorRadians: sequence })
const ready = (bodyId: string, sequence: number, trouble: string | null): TerrainReply =>
  ({ type: 'body', bodyId, version: 'v', radius: 3, lowest: 1, highest: 2, models: [], trouble, sequence })

/** A server with a hand-held line, worked until it has nothing left to do. */
function serverByHand() {
  const replies: TerrainReply[] = []
  const server = new TerrainServer(load, (reply) => replies.push(reply))
  return {
    server,
    replies,
    async finish() {
      let done = false
      const work = (async () => { while (await server.step()); done = true })()
      while (!done) await pass(10)
      await work
    },
    tiles: () => replies.flatMap((reply) => reply.type === 'tile' ? [reply.tile] : []),
    covers: () => replies.flatMap((reply) => reply.type === 'cover' ? [reply] : []),
  }
}
const ask = (interest: Interest, revision: number): TerrainRequest => ({ type: 'interest', interest: { ...interest, revision } })

let clients: TerrainClient[]
const connected = (network: Network) => {
  const client = new TerrainClient(network.connect, HELD)
  clients.push(client)
  return client
}

beforeEach(() => {
  vi.useFakeTimers()
  broken = () => false
  loads = []
  clients = []
})
afterEach(() => {
  clients.forEach((client) => client.close())
  vi.useRealTimers()
})

describe('server and client over a slow line that mixes up the order', () => {
  it('ends with the finest ground under the craft', async () => {
    const client = connected(new Network())
    const eye = above(HERE, GROUND + 100)
    client.want(contact(eye, [{ position: above(HERE, GROUND), secondsAhead: 5 }]))
    client.want(view(eye, { path: [{ position: above(HERE, GROUND), secondsAhead: 5 }], maxTiles: 400 }))
    await pass(4000)
    expect(client.under('moon', HERE)?.id.lod).toBe(16)
    const drawn = client.drawable('view')
    expect(drawn.find((tile) => holds(tile, HERE))?.id.lod).toBe(16)
    expectWhole(drawn, eye)
  })

  it.each([1, 2])('never leaves a hole in what it draws, at any moment on the way (%i)', async (seed) => {
    const client = connected(new Network(seed))
    let meters = 0
    let shown = false
    await pass(2000, () => {
      meters += 60
      const eye = along(meters, 3000)
      client.want(contact(eye, [{ position: along(meters + 5000, 0), secondsAhead: 5 }]))
      client.want(view(eye))
      const drawn = client.drawable('view')
      shown ||= drawn.length > 0
      if (shown) expectWhole(drawn, eye)
    })
    expect(shown).toBe(true)
  })

  it('keeps ground up while it drops what it no longer needs', async () => {
    const network = new Network(5, 1)
    const client = connected(network)
    const held = new Set<string>()
    let most = 0
    client.onTile((tile) => held.add(tile.key))
    let shown = false
    for (let stop = 0; stop < 4; stop++) {
      const eye = above([Math.cos(stop), 0.4, Math.sin(stop)], 500, 50_000)
      client.want(view(eye, { bodyId: 'ball', maxTiles: 400, finestWithin: 4000 }))
      await pass(1000, () => {
        const drawn = client.drawable('view')
        shown ||= drawn.length > 0
        if (shown) expect(drawn.length).toBeGreaterThan(0)
        network.requests.splice(0).forEach((request) => { if (request.type === 'dropped') request.keys.forEach((key) => held.delete(key)) })
        most = Math.max(most, held.size)
      })
      expectWhole(client.drawable('view'), eye, 50_000)
    }
    expect(network.tiles().length).toBeGreaterThan(1300)
    expect(most).toBe(HELD)
  })

  it('keeps drawing and recovers when the worker dies', async () => {
    const network = new Network()
    const client = connected(network)
    const eye = above(HERE, GROUND + 2000)
    client.want(view(eye))
    await pass(1000)
    const before = client.drawable('view')
    expect(before.length).toBeGreaterThan(0)
    network.kill()
    expect(client.error).not.toBeNull()
    expect(client.drawable('view')).toEqual(before)
    const next = along(20, GROUND + 100)
    client.want(view(next, { path: [{ position: along(20, GROUND), secondsAhead: 2 }], maxTiles: 400 }))
    await pass(5000, () => expect(client.drawable('view').length).toBeGreaterThan(0))
    expect(network.connections).toBe(2)
    expect(client.error).toBeNull()
    expect(client.under('moon', next)?.id.lod).toBe(16)
    expectWhole(client.drawable('view'), next)
  })

  it('reports a failed chunk, keeps the parent, then finishes when the chunk loads', async () => {
    broken = (path) => path.includes('/1024/')
    const network = new Network()
    const client = connected(network)
    const eye = above(HERE, GROUND + 100)
    client.want(contact(eye, [{ position: above(HERE, GROUND), secondsAhead: 5 }]))
    await pass(16_000)
    const chunk = loads.find(({ path }) => path.includes('/1024/'))!.path
    const tries = loads.filter(({ path }) => path === chunk).map(({ at }) => at)
    expect(tries.map((at) => at - tries[0])).toEqual([0, 1000, 3000, 7000, 15_000])
    expect(network.replies.filter((reply) => reply.type === 'error' && reply.message.includes(chunk))).toHaveLength(1)
    expect(client.error).toContain('/1024/')
    // Asking for the bounds again says nothing about the trouble.
    const bounds = client.describe('moon')
    await pass(500)
    expect(await bounds).toMatchObject({ radius: RADIUS })
    expect(client.error).toContain('/1024/')
    expect(client.under('moon', HERE)?.id.lod).toBe(3)
    expectWhole(client.drawable('contact'), eye)

    broken = () => false
    await pass(9000)
    expect(client.under('moon', HERE)?.id.lod).toBe(16)
    expect(client.error).toBeNull()
  })

  it('builds all other ground while one file fails', async () => {
    let bad: string | undefined
    broken = (path) => path.includes('/1024/') && path === (bad ??= path)
    const client = connected(new Network())
    // Contact is served first, so the file that fails is one it needs.
    client.want(contact(above(HERE, GROUND)))
    const there = above([-0.6, 0.2, -0.7], 2927)
    client.want(view(there))
    await pass(3000)
    expect(client.under('moon', HERE)?.id.lod).toBe(3)
    expect(client.error).toContain(bad)
    expect(client.drawable('view').find((tile) => holds(tile, there))?.id.lod).toBe(16)
  })

  it('sends nothing more for a cancelled interest', async () => {
    const network = new Network()
    const client = connected(network)
    client.want(view(above(HERE, 1000)))
    await pass(600)
    client.cancel('view')
    expect(client.drawable('view')).toEqual([])
    await pass(200)
    const { length } = network.replies
    await pass(1000)
    expect(network.replies).toHaveLength(length)
    expect(length).toBeGreaterThan(20)
  })
})

describe('terrain server', () => {
  it('sends a tile once, and again after it was dropped', async () => {
    const { server, finish, tiles, covers } = serverByHand()
    const interest = contact(above(HERE, GROUND + 100))
    server.receive(ask(interest, 1))
    await finish()
    server.receive(ask(interest, 2))
    server.receive(ask(view(above(HERE, GROUND + 100), { maxErrorRadians: 0.1, maxTiles: 100 }), 3))
    await finish()
    const keys = tiles().map(({ key }) => key)
    expect(new Set(keys).size).toBe(keys.length)

    // The client dropped both before the last cover, which still names them, could arrive.
    const leaf = covers().findLast(({ id }) => id === 'contact')!.tiles.at(-1)!
    const parent = tileKey(tileParent(tiles().find(({ key }) => key === leaf)!.id)!, leaf.split(':')[0].slice('moon@'.length))
    server.receive({ type: 'dropped', keys: [leaf, parent] })
    await finish()
    expect(tiles().slice(keys.length).map(({ key }) => key).sort()).toEqual([leaf, parent].sort())
    expect(covers().findLast(({ id }) => id === 'contact')!.tiles).toContain(leaf)
  })

  it('gives identical bytes for a key from two servers asked in different orders', async () => {
    const [one, other] = [serverByHand(), serverByHand()]
    const [here, there] = [contact(above(HERE, GROUND)), contact(along(3, GROUND))]
    one.server.receive(ask(here, 1))
    await one.finish()
    one.server.receive(ask(there, 2))
    await one.finish()
    other.server.receive(ask(there, 1))
    await other.finish()
    other.server.receive(ask(here, 2))
    await other.finish()
    const byKey = new Map(one.tiles().map((tile) => [tile.key, tile]))
    const shared = other.tiles().filter(({ key }) => byKey.has(key))
    expect(shared.some(({ id }) => id.lod === 16)).toBe(true)
    expect(shared.length).toBeGreaterThan(150)
    for (const tile of shared) expect(tile).toEqual(byKey.get(tile.key))
  })

  it('opens a body once, however many ask while it opens', async () => {
    const { server, finish, replies } = serverByHand()
    server.receive({ type: 'describe', bodyId: 'moon' })
    server.receive(ask(contact(above(HERE, GROUND + 100)), 1))
    server.receive(ask(view(above(HERE, GROUND + 100), { maxErrorRadians: 0.1, finestWithin: 0 }), 2))
    server.receive({ type: 'describe', bodyId: 'moon' })
    await finish()
    server.receive({ type: 'describe', bodyId: 'moon' })
    expect(loads.filter(({ path }) => path.endsWith('index.json'))).toHaveLength(1)
    expect(replies.at(-1)).toMatchObject({ type: 'body', bodyId: 'moon', radius: RADIUS })
  })

  it('draws fine ground beside a fast, low path, though interests change after every tile', async () => {
    const { client, deliver } = byHand()
    client.want(view(above(HERE, GROUND)))
    const server = new TerrainServer(load, deliver)
    const HEIGHT = GROUND + 100
    const SPEED = 1700
    let meters = 0
    for (let revision = 1; revision <= 600; revision++) {
      const path = Array.from({ length: 20 }, (_, i) => ({ position: along(meters + (i + 1) * SPEED, HEIGHT), secondsAhead: i + 1 }))
      server.receive(ask(view(along(meters, HEIGHT), { path, maxTiles: 400 }), revision))
      const step = server.step()
      while (decoding.size) await Promise.all(decoding)
      await step
      meters += SPEED / 285
    }
    const eye = along(meters, HEIGHT)
    const drawn = client.drawable('view')
    // The worst error drawn to either side, 1 to 30 km from the path.
    let worst = 0
    for (const side of [-30_000, -10_000, -3000, -1000, 1000, 3000, 10_000, 30_000]) {
      const north = unit([eye[1] * EAST[2] - eye[2] * EAST[1], eye[2] * EAST[0] - eye[0] * EAST[2], eye[0] * EAST[1] - eye[1] * EAST[0]])
      const at = unit(eye).map((value, i) => value + (north[i] * side) / RADIUS) as Vec3
      const tile = drawn.find((one) => holds(one, at))!
      worst = Math.max(worst, tile.heightError / Math.max(1, distanceToTile(eye, tile.id, RADIUS, tile)))
    }
    client.close()
    expect(worst / PIXEL).toBeLessThan(25)
  })

  it('serves contact before the view', async () => {
    const { server, finish, covers, replies, tiles } = serverByHand()
    // First once, so that no file is waited for, which would let the view go ahead.
    server.receive(ask(contact(above(HERE, GROUND)), 1))
    await finish()
    server.receive({ type: 'dropped', keys: tiles().map(({ key }) => key) })
    server.receive({ type: 'cancel', id: 'contact', revision: 2 })
    replies.length = 0
    server.receive(ask(view(above(HERE, GROUND)), 3))
    server.receive(ask(contact(above(HERE, GROUND)), 4))
    await finish()
    const firstView = replies.indexOf(covers().find(({ id }) => id === 'view')!)
    const lastContact = replies.indexOf(covers().findLast(({ id }) => id === 'contact')!)
    expect(firstView).toBeGreaterThan(lastContact)
  })

  it('builds the whole body coarse before anything finer, so that a long jump finds no hole', async () => {
    const { server, finish, tiles } = serverByHand()
    server.receive(ask(view(above(HERE, 100_000), { maxTiles: 200 }), 1))
    await finish()
    const levels = tiles().map(({ id }) => id.lod)
    expect(levels.length).toBeGreaterThan(96)
    expect(levels.map((lod) => lod === 2)).toEqual(levels.map((_, i) => i < 96))
  })

  it('is not misled by requests that arrive late', async () => {
    const { server, finish, covers, replies } = serverByHand()
    server.receive(ask(contact(above(HERE, GROUND + 100)), 3))
    server.receive(ask(contact(above([1, 0, 0], 100)), 2))
    server.receive({ type: 'cancel', id: 'contact', revision: 1 })
    await finish()
    expect(new Set(covers().map(({ revision }) => revision))).toEqual(new Set([3]))
    const { length } = replies
    server.receive({ type: 'cancel', id: 'contact', revision: 5 })
    server.receive(ask(contact(above([0, 1, 0], 100)), 4))
    await finish()
    expect(replies).toHaveLength(length)
  })

  it('keeps trying to open a body whose description fails, and says so once', async () => {
    broken = (path) => path.endsWith('manifest.json')
    const { server, finish, replies } = serverByHand()
    server.receive({ type: 'describe', bodyId: 'ball' })
    const finished = finish()
    await wait(3500)
    expect(replies).toEqual([{ type: 'error', bodyId: 'ball', sequence: 1, message: expect.stringContaining('/ball/manifest.json') }])
    broken = () => false
    await finished
    expect(replies.at(-1)).toMatchObject({ type: 'body', bodyId: 'ball' })
  })

  it('gives up on a body that cannot be opened once nobody wants it, and tries again when asked', async () => {
    broken = (path) => path.endsWith('manifest.json')
    const { server, finish, replies } = serverByHand()
    server.receive(ask(view(above(HERE, 0), { bodyId: 'ball' }), 1))
    server.receive({ type: 'describe', bodyId: 'moon' })
    const finished = finish()
    await wait(500)
    server.receive({ type: 'cancel', id: 'view', revision: 2 })
    await wait(20_000)
    const tries = (body: string) => loads.filter(({ path }) => path.includes(`/${body}/manifest`)).length
    expect(tries('ball')).toBe(1)
    expect(tries('moon')).toBeGreaterThan(4)
    broken = () => false
    await finished
    server.receive({ type: 'describe', bodyId: 'ball' })
    await finish()
    expect(replies.at(-1)).toMatchObject({ type: 'body', bodyId: 'ball' })
  })

  it('stops asking for a failed chunk that nobody wants any more', async () => {
    broken = (path) => path.includes('/1024/')
    const { server, finish, replies } = serverByHand()
    server.receive(ask(contact(above(HERE, GROUND + 100)), 1))
    const finished = finish()
    await wait(500)
    server.receive({ type: 'cancel', id: 'contact', revision: 2 })
    await finished
    expect(replies.at(-1)).toMatchObject({ type: 'body', bodyId: 'moon' })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('terrain client', () => {
  const root = plain({})
  const child = plain({ lod: 3 })
  const sibling = plain({ lod: 3, x: 1 })

  it('ignores a cover for an older revision, and an older cover for the same one', () => {
    const { client, deliver } = byHand()
    client.want(view([0, 0, RADIUS]))
    ;[root, child].forEach((tile) => deliver({ type: 'tile', tile }))
    deliver(cover(3, 1, [child]))
    deliver(cover(2, 1, [root]))
    expect(client.drawable('view')).toEqual([child])
    expect(client.maxErrorRadians('view')).toBe(3)

    // Another body, then a cover for the first one that was still on its way.
    client.want(view([0, 0, RADIUS], { bodyId: 'ball' }))
    deliver(cover(4, 1, [root]))
    expect(client.drawable('view')).toEqual([])
    client.cancel('view')
    client.want(view([0, 0, RADIUS]))
    deliver(cover(5, 1, [root]))
    expect(client.drawable('view')).toEqual([])
    client.close()
  })

  it('draws a parent in place of all it covers, and the old cover until the new one is whole', () => {
    const { client, deliver } = byHand()
    client.want(view([0, 0, RADIUS]))
    deliver(cover(1, 1, [child, sibling]))
    expect(client.drawable('view')).toEqual([])
    deliver({ type: 'tile', tile: child })
    expect(client.drawable('view')).toEqual([])
    deliver({ type: 'tile', tile: root })
    expect(client.drawable('view')).toEqual([root])
    deliver(cover(2, 1, [plain({ x: 3 })]))
    expect(client.drawable('view')).toEqual([root])
    expect(client.maxErrorRadians('view')).toBe(1)
    deliver({ type: 'tile', tile: sibling })
    expect(client.drawable('view')).toEqual([child, sibling])
    client.close()
  })

  it('drops the least recently covered tiles, but none that a cover may still draw', () => {
    const { client, posted, deliver } = byHand()
    client.want(view([0, 0, RADIUS]))
    client.want(contact([0, 0, RADIUS]))
    const [older, newer] = [plain({ x: 1 }), plain({ x: 2 })]
    ;[root, older, newer].forEach((tile) => deliver({ type: 'tile', tile }))
    deliver(cover(1, 1, [child]))
    expect(client.drawable('view')).toEqual([root])
    deliver(cover(2, 1, [plain({ x: 3 })]))
    deliver(cover(3, 2, [older], 'contact'))
    deliver(cover(4, 2, [root], 'contact'))
    client.cancel('contact')
    for (let x = 0; x < 1198; x++) deliver({ type: 'tile', tile: plain({ lod: 12, x }) })
    expect(posted.at(-1)).toEqual({ type: 'dropped', keys: [newer.key] })
    for (let x = 1198; x < 2500; x++) deliver({ type: 'tile', tile: plain({ lod: 12, x }) })
    expect(client.drawable('view')).toEqual([root])
    client.close()
  })

  it('hands on the models that stand on a body', () => {
    const { client, deliver } = byHand()
    expect(client.models('moon')).toBeUndefined()
    const models: PlacedModel[] = [{ model: 'launchPad', position: [0, 0, 3], north: [0, 1, 0] }]
    deliver({ ...ready('moon', 1, null), models } as TerrainReply)
    expect(client.models('moon')).toEqual(models)
    expect(client.models('earth')).toBeUndefined()
  })

  it('sends an interest at most 5 times a second, and the latest last', () => {
    const { client, posted } = byHand()
    for (let ms = 0; ms < 990; ms += 10) {
      client.want(view([ms, 0, RADIUS]))
      vi.advanceTimersByTime(10)
    }
    expect(posted).toHaveLength(5)
    vi.advanceTimersByTime(1000)
    expect(posted).toHaveLength(6)
    expect(posted.at(-1)).toMatchObject({ interest: { eye: [980, 0, RADIUS] } })
    client.want(view([0, 0, RADIUS]))
    client.want(view([0, 0, RADIUS], { bodyId: 'ball' }))
    vi.advanceTimersByTime(1000)
    expect(posted).toHaveLength(8)
    expect(posted.at(-1)).toMatchObject({ interest: { bodyId: 'ball' } })
    client.close()
  })

  it('takes the covers of a new server, which counts them from the start', () => {
    const { client, deliver, lose } = byHand()
    client.want(view([0, 0, RADIUS]))
    ;[root, child].forEach((tile) => deliver({ type: 'tile', tile }))
    deliver(cover(9, 1, [root]))
    lose()
    vi.advanceTimersByTime(1000)
    deliver(cover(1, 1, [child]))
    expect(client.drawable('view')).toEqual([child])
    client.close()
  })

  it('is not misled by an error that arrives after its recovery', () => {
    const { client, deliver } = byHand()
    client.want(view([0, 0, RADIUS]))
    deliver(ready('moon', 2, null))
    deliver({ type: 'error', bodyId: 'moon', message: 'late', sequence: 1 })
    expect(client.error).toBeNull()
    deliver({ type: 'error', bodyId: 'moon', message: 'new', sequence: 4 })
    deliver(ready('moon', 3, null))
    expect(client.error).toBe('new')
    client.close()
  })

  it('reports trouble only for bodies it still wants', () => {
    const { client, deliver } = byHand()
    client.want(view([0, 0, RADIUS], { bodyId: 'ball' }))
    deliver({ type: 'error', bodyId: 'ball', message: 'no ball', sequence: 1 })
    expect(client.error).toBe('no ball')
    client.want(view([0, 0, RADIUS]))
    expect(client.error).toBeNull()
    const asked = client.describe('ball')
    expect(client.error).toBe('no ball')
    client.close()
    return expect(asked).rejects.toThrow()
  })

  it('waits longer each time a worker dies, until one has sent ground', () => {
    const { client, posted, deliver, lose } = byHand()
    client.want(view([0, 0, RADIUS]))
    const waits = (times: number, crash: () => void) => Array.from({ length: times }, () => {
      crash()
      lose()
      const { length } = posted
      let ms = 0
      while (posted.length === length) { vi.advanceTimersByTime(100); ms += 100 }
      return ms
    })
    expect(waits(5, () => deliver(ready('moon', 1, null)))).toEqual([1000, 2000, 4000, 8000, 8000])
    expect(waits(1, () => deliver({ type: 'tile', tile: root }))).toEqual([1000])
    client.close()
  })

  it('asks for a description again when the worker dies, and gives up when closed', async () => {
    const { client, posted, deliver, lose } = byHand()
    const moonBody = client.describe('moon')
    lose()
    vi.advanceTimersByTime(1000)
    expect(posted).toEqual([{ type: 'describe', bodyId: 'moon' }, { type: 'describe', bodyId: 'moon' }])
    deliver(ready('moon', 1, null))
    expect(await moonBody).toEqual({ radius: 3, lowest: 1, highest: 2 })

    const ball = client.describe('ball')
    client.want(view([0, 0, RADIUS]))
    lose()
    client.close()
    await expect(ball).rejects.toThrow()
    await expect(client.describe('moon')).rejects.toThrow()
    client.want(view([0, 0, RADIUS]))
    expect(vi.getTimerCount()).toBe(0)
  })
})
