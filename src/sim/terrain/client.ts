import { parentKey, tileAt, tileKey } from './cube'
import type { Vec3 } from './cube'
import { retryDelay } from './messages'
import type { PlacedModel, TerrainInterest, TerrainReply, TerrainRequest, TerrainTile, TerrainTransport } from './messages'
import { FINEST_LEVEL } from './select'

/** Two full views, about 16 KB each on a body with water, so that ground seen before is still here when the camera comes back. */
const MAX_TILES = 4500
/** Least time between two sends of one interest. */
const SEND_MS = 200

interface Cover {
  tiles: string[]
  /** The parent of every covered tile and of each of its ancestors: all that may stand in for them. */
  parents: Map<string, string | null>
  maxErrorRadians: number
}

interface Want {
  interest: TerrainInterest
  /** Covers below this revision answer another body, or an interest since cancelled. */
  since: number
  /** Of the latest cover. */
  sequence: number
  latest?: Cover
  /** The last one drawn, kept until the latest can be. */
  drawn?: Cover
  /** Running since the last send. */
  timer?: ReturnType<typeof setTimeout>
  unsent: boolean
}

interface BodyBounds { radius: number; lowest: number; highest: number }
interface Question { answer: Promise<BodyBounds>; resolve: (body: BodyBounds) => void; reject: (error: Error) => void }

/** Asks a terrain server for ground, and holds what it sends. */
export class TerrainClient {
  private readonly connect: () => TerrainTransport
  private readonly maxTiles: number
  private transport: TerrainTransport | null = null
  private closed = false
  private losses = 0
  private reconnecting?: ReturnType<typeof setTimeout>
  private revision = 0
  private readonly wants = new Map<string, Want>()
  /** Least recently covered first. */
  private readonly tiles = new Map<string, TerrainTile>()
  private readonly versions = new Map<string, string>()
  private readonly placed = new Map<string, PlacedModel[]>()
  private readonly questions = new Map<string, Question>()
  /** Why each body's ground is late, or null, and the reply that said so. */
  private readonly troubles = new Map<string, { sequence: number; message: string | null }>()
  private readonly listeners = new Set<(tile: TerrainTile) => void>()

  constructor(connect: () => TerrainTransport, maxTiles = MAX_TILES) {
    this.connect = connect
    this.maxTiles = maxTiles
    this.open()
  }

  /** Why ground asked for is late, while it is; null when all is well. */
  get error(): string | null {
    if (!this.transport) return 'The terrain server stopped'
    const wanted = [...this.questions.keys(), ...[...this.wants.values()].map(({ interest }) => interest.bodyId)]
    return wanted.map((bodyId) => this.troubles.get(bodyId)?.message).find(Boolean) ?? null
  }

  describe(bodyId: string): Promise<BodyBounds> {
    if (this.closed) return Promise.reject(new Error('The terrain client is closed'))
    const asked = this.questions.get(bodyId)
    if (asked) return asked.answer
    const question = {} as Question
    question.answer = new Promise((resolve, reject) => Object.assign(question, { resolve, reject }))
    this.questions.set(bodyId, question)
    this.post({ type: 'describe', bodyId })
    return question.answer
  }

  /** Sent at most 5 times a second; the latest wins. */
  want(latest: Omit<TerrainInterest, 'revision'>): void {
    if (this.closed) return
    const interest = { ...latest, revision: ++this.revision }
    let want = this.wants.get(interest.id)
    if (!want) {
      want = { interest, since: interest.revision, sequence: 0, unsent: true }
      this.wants.set(interest.id, want)
    } else if (want.interest.bodyId !== interest.bodyId) {
      want.since = interest.revision
      want.latest = want.drawn = undefined
    }
    want.interest = interest
    want.unsent = true
    if (want.timer === undefined) this.send(want)
  }

  cancel(id: string): void {
    const want = this.wants.get(id)
    if (!want) return
    clearTimeout(want.timer)
    this.wants.delete(id)
    this.post({ type: 'cancel', id, revision: ++this.revision })
  }

  /** Ground without holes or overlap, or nothing until there is enough for that. */
  drawable(id: string): TerrainTile[] {
    const want = this.wants.get(id)
    const latest = want?.latest && this.fill(want.latest)
    if (latest) want.drawn = want.latest
    return latest ?? (want?.drawn && this.fill(want.drawn)) ?? []
  }

  /** All that is held of the latest cover, and of the coarser tiles above it. */
  covering(id: string): TerrainTile[] {
    return [...this.wants.get(id)?.latest?.parents.keys() ?? []].flatMap((key) => this.tiles.get(key) ?? [])
  }

  /** Whether every tile of the latest cover is here, so that waiting brings no more. */
  isWhole(id: string): boolean {
    return !!this.wants.get(id)?.latest?.tiles.every((key) => this.tiles.has(key))
  }

  /** The error reached by what `drawable` last gave, in radians. */
  maxErrorRadians(id: string): number | undefined {
    return this.wants.get(id)?.drawn?.maxErrorRadians
  }

  /** The finest tile held in a direction. */
  under(bodyId: string, direction: Vec3): TerrainTile | undefined {
    const version = this.versions.get(bodyId)
    if (version === undefined) return undefined
    for (let lod = FINEST_LEVEL; lod >= 0; lod--) {
      const tile = this.tiles.get(tileKey(tileAt(bodyId, direction, lod), version))
      if (tile) return tile
    }
    return undefined
  }

  /** The models that stand on a body, once the server has opened it. */
  models(bodyId: string): PlacedModel[] | undefined {
    return this.placed.get(bodyId)
  }

  onTile(listener: (tile: TerrainTile) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  close(): void {
    this.closed = true
    this.transport?.close()
    this.transport = null
    clearTimeout(this.reconnecting)
    for (const { timer } of this.wants.values()) clearTimeout(timer)
    for (const { reject } of this.questions.values()) reject(new Error('The terrain client was closed'))
    for (const store of [this.wants, this.questions, this.tiles, this.listeners]) store.clear()
  }

  private open(): void {
    const transport = this.connect()
    this.transport = transport
    this.troubles.clear()
    transport.onReply((reply) => {
      if (this.transport !== transport) return
      this.receive(reply)
    })
    transport.onLost(() => {
      if (this.transport !== transport) return
      transport.close()
      this.transport = null
      this.reconnecting = setTimeout(() => this.open(), retryDelay(++this.losses))
    })
    for (const bodyId of this.questions.keys()) this.post({ type: 'describe', bodyId })
    for (const want of this.wants.values()) {
      clearTimeout(want.timer)
      want.sequence = 0
      this.send(want)
    }
  }

  private post(request: TerrainRequest): void {
    this.transport?.post(request)
  }

  private send(want: Want): void {
    want.unsent = false
    this.post({ type: 'interest', interest: want.interest })
    want.timer = setTimeout(() => {
      want.timer = undefined
      if (want.unsent) this.send(want)
    }, SEND_MS)
  }

  private receive(reply: TerrainReply): void {
    if (reply.type === 'tile') this.keep(reply.tile)
    else if (reply.type === 'cover') this.cover(reply)
    else if (reply.type === 'error') this.hear(reply.bodyId, reply.sequence, reply.message)
    else {
      const { bodyId, sequence, version, radius, lowest, highest, models, trouble } = reply
      this.versions.set(bodyId, version)
      this.placed.set(bodyId, models)
      this.hear(bodyId, sequence, trouble)
      this.questions.get(bodyId)?.resolve({ radius, lowest, highest })
      this.questions.delete(bodyId)
    }
  }

  private hear(bodyId: string, sequence: number, message: string | null): void {
    if (sequence > (this.troubles.get(bodyId)?.sequence ?? 0)) this.troubles.set(bodyId, { sequence, message })
  }

  private keep(tile: TerrainTile): void {
    // Only now has the server shown that it works: one can answer and still fail at its first tile.
    this.losses = 0
    // A new server does not know what the last one sent.
    if (this.tiles.has(tile.key)) return
    this.tiles.set(tile.key, tile)
    this.trim()
    for (const listener of this.listeners) listener(tile)
  }

  private cover({ id, revision, sequence, tiles, maxErrorRadians }: Extract<TerrainReply, { type: 'cover' }>): void {
    const want = this.wants.get(id)
    if (!want || revision < want.since || sequence <= want.sequence) return
    const parents = new Map<string, string | null>()
    for (const key of tiles) {
      for (let at: string | null = key; at && !parents.has(at); at = parents.get(at)!) {
        parents.set(at, want.latest?.parents.get(at) ?? parentKey(at))
      }
    }
    want.sequence = sequence
    want.latest = { tiles, parents, maxErrorRadians }
    for (const key of parents.keys()) {
      const tile = this.tiles.get(key)
      if (!tile) continue
      this.tiles.delete(key)
      this.tiles.set(key, tile)
    }
    this.trim()
  }

  /** Drops tiles past the limit, but never one that a cover in use may draw. */
  private trim(): void {
    if (this.tiles.size <= this.maxTiles) return
    const covers = [...this.wants.values()].flatMap(({ latest, drawn }) => [latest, drawn])
    const keys: string[] = []
    for (const key of this.tiles.keys()) {
      if (this.tiles.size <= this.maxTiles) break
      if (covers.some((cover) => cover?.parents.has(key))) continue
      this.tiles.delete(key)
      keys.push(key)
    }
    if (keys.length) this.post({ type: 'dropped', keys })
  }

  /** Each covered tile, or its nearest held ancestor in place of all that it covers. Null if there is a hole. */
  private fill({ tiles, parents }: Cover): TerrainTile[] | null {
    const chosen = new Map<string, TerrainTile>()
    const standIns = new Set<string>()
    for (const key of tiles) {
      let at: string | null = key
      while (at && !this.tiles.has(at)) at = parents.get(at)!
      if (!at) return null
      if (at !== key) standIns.add(at)
      chosen.set(at, this.tiles.get(at)!)
    }
    if (!standIns.size) return [...chosen.values()]
    const isHidden = (key: string) => {
      for (let at = parents.get(key); at; at = parents.get(at)) if (standIns.has(at)) return true
      return false
    }
    return [...chosen].flatMap(([key, tile]) => isHidden(key) ? [] : [tile])
  }
}
