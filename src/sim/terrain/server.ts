import { tileChildren, tileKey, tileParent } from './cube'
import type { TileId } from './cube'
import { openGround } from './ground'
import type { BodyManifest, Ground } from './ground'
import type { LoadBytes } from './mapLayers'
import { retryDelay } from './messages'
import type { TerrainInterest, TerrainReply, TerrainRequest, TerrainTile } from './messages'
import { COARSEST_LEVEL, selectTiles } from './select'
import type { HeldTile } from './select'
import { buildTile, pointSpacing } from './tile'

/**
 * Tiles built from one selection before the next. Its tiles for the path and for the rest take turns, path
 * first, so selecting after each one would only ever build the path.
 */
const TURN = 4
/** Tiles kept to build children on, about 16 KB each on a body with water. One dropped too early is only built again. */
const MAX_BUILT = 4500

interface Body {
  /** Null while it opens. */
  ground: Ground | null
  /** Whether a `describe` waits for it to open. */
  asked: boolean
  /** Files on their way, and why each has failed, if it has. */
  files: Map<string, string | null>
}

interface Want {
  interest: TerrainInterest
  /** Whether to select again once the turn is over. */
  stale: boolean
  turn: TileId[]
  /** All that the last selection found missing. */
  missing: TileId[]
  /** The tiles it was made from. */
  used: Set<string>
  lastCover: string
}

/** Answers interests with covers and tiles. Knows nothing of time, flight or drawing. */
export class TerrainServer {
  private readonly load: LoadBytes
  private readonly reply: (reply: TerrainReply) => void
  private readonly bodies = new Map<string, Body>()
  private readonly wants = new Map<string, Want>()
  /** The newest revision seen of every interest, cancelled ones too, so that late requests are known as such. */
  private readonly revisions = new Map<string, number>()
  /** What the client holds. */
  private readonly sent = new Map<string, HeldTile>()
  /** Least recently used first. */
  private readonly built = new Map<string, TerrainTile>()
  private sequence = 0
  private wake = () => {}

  constructor(load: LoadBytes, reply: (reply: TerrainReply) => void) {
    this.load = load
    this.reply = reply
  }

  receive(request: TerrainRequest): void {
    if (request.type === 'describe') {
      const body = this.open(request.bodyId)
      if (body.ground) this.describe(body, body.ground)
      else body.asked = true
    }
    else if (request.type === 'interest') this.want(request.interest)
    else if (request.type === 'cancel') {
      if (this.isNew(request.id, request.revision)) this.wants.delete(request.id)
    } else {
      for (const key of request.keys) this.sent.delete(key)
      for (const want of this.wants.values()) want.stale ||= request.keys.some((key) => want.used.has(key))
    }
    this.wake()
  }

  /** Builds at most one tile, waiting for files if all that is wanted needs them. False when there is nothing to do. */
  async step(): Promise<boolean> {
    while (!this.buildNext()) {
      if (![...this.bodies.values()].some(({ files }) => files.size)) return false
      await new Promise<void>((resolve) => { this.wake = resolve })
    }
    return true
  }

  private isNew(id: string, revision: number): boolean {
    if (revision <= (this.revisions.get(id) ?? -1)) return false
    this.revisions.set(id, revision)
    return true
  }

  private want(interest: TerrainInterest): void {
    if (!this.isNew(interest.id, interest.revision)) return
    const last = this.wants.get(interest.id)
    // The turn goes on, or interests that change faster than it ends would only ever get tiles for the path.
    const kept = last?.interest.bodyId === interest.bodyId ? last : { turn: [], missing: [], used: new Set<string>(), lastCover: '' }
    this.wants.set(interest.id, { ...kept, interest, stale: true })
    this.open(interest.bodyId)
  }

  private open(bodyId: string): Body {
    const known = this.bodies.get(bodyId)
    if (known) return known
    const body: Body = { ground: null, asked: false, files: new Map() }
    this.bodies.set(bodyId, body)
    const path = `/data/bodies/${bodyId}/manifest.json`
    void this.fetch(bodyId, body, path, async () => {
      try {
        const manifest = JSON.parse(new TextDecoder().decode(await this.load(path))) as BodyManifest
        body.ground = await openGround(bodyId, manifest, this.load)
      } catch (error) {
        throw new Error(`Could not open ${path}: ${error}`, { cause: error })
      }
    })
    return body
  }

  private describe({ files }: Body, { bodyId, version, radius, lowest, highest, models }: Ground): void {
    const trouble = [...files.values()].find((reason) => reason !== null) ?? null
    this.reply({ type: 'body', bodyId, sequence: ++this.sequence, version, radius, lowest, highest, models, trouble })
  }

  /** Tries until the file is here or no longer wanted. */
  private async fetch(bodyId: string, body: Body, path: string, load: () => Promise<void>): Promise<void> {
    if (body.files.has(path)) return
    const opening = !body.ground
    body.files.set(path, null)
    for (let failures = 1; ; failures++) {
      try {
        await load()
        break
      } catch (error) {
        const { message } = error as Error
        if (failures === 1) this.reply({ type: 'error', bodyId, sequence: ++this.sequence, message })
        body.files.set(path, message)
        await new Promise((resolve) => { setTimeout(resolve, retryDelay(failures)) })
        if (!this.isWanted(bodyId, body, path)) break
      }
    }
    const failed = body.files.get(path)
    body.files.delete(path)
    if (!body.ground) this.bodies.delete(bodyId)
    else if (opening || failed) this.describe(body, body.ground)
    for (const want of this.wants.values()) want.stale = true
    this.wake()
  }

  private isWanted(bodyId: string, { ground, asked }: Body, path: string): boolean {
    const wants = [...this.wants.values()].filter(({ interest }) => interest.bodyId === bodyId)
    if (!ground) return asked || wants.length > 0
    return wants.some(({ missing }) => missing.some((id) => this.filesFor(ground, id).includes(path)))
  }

  /** The tile to build first for this one: its highest ancestor that is not here, or itself. */
  private firstFor(ground: Ground, id: TileId): TileId {
    const isBuilt = (one: TileId) => this.built.has(tileKey(one, ground.version))
    let first = id
    for (let next = isBuilt(id) ? null : tileParent(id); next && !isBuilt(next); next = tileParent(next)) first = next
    return first
  }

  private filesFor(ground: Ground, id: TileId): string[] {
    const first = this.firstFor(ground, id)
    return ground.missing(first, 2 * pointSpacing(ground.radius, first.lod))
  }

  /** Whether the tile can be built now; asks for its files if not. */
  private canBuild(body: Body, ground: Ground, id: TileId): boolean {
    const files = this.filesFor(ground, id)
    for (const path of files) void this.fetch(ground.bodyId, body, path, () => ground.fetch(path))
    return files.length === 0
  }

  private buildNext(): boolean {
    const contactFirst = [...this.wants.values()].sort((a, b) => Number(a.interest.cullBeyondHorizon) - Number(b.interest.cullBeyondHorizon))
    for (const want of contactFirst) {
      const body = this.bodies.get(want.interest.bodyId)
      const ground = body?.ground
      if (!ground) continue
      while (want.turn.length || want.stale) {
        if (!want.turn.length) this.select(want, body, ground)
        const [id] = want.turn
        if (!id) break
        const key = tileKey(id, ground.version)
        if (this.sent.has(key) || !this.canBuild(body, ground, id)) {
          want.turn.shift()
          continue
        }
        const first = this.firstFor(ground, id)
        const tile = this.build(ground, first)
        if (first === id) {
          want.turn.shift()
          const { heightError, minHeight, maxHeight } = tile
          this.sent.set(key, { heightError, minHeight, maxHeight })
          this.reply({ type: 'tile', tile })
        }
        return true
      }
    }
    return false
  }

  private select(want: Want, body: Body, ground: Ground): void {
    const { id, revision } = want.interest
    const used = new Set<string>()
    const { cover, missing, maxErrorRadians } = selectTiles(want.interest, ground, (one) => {
      const key = tileKey(one, ground.version)
      const tile = this.sent.get(key)
      if (tile) used.add(key)
      return tile
    })
    want.used = used
    // A parent drawn for one missing child hides the ground under the other three, so in a view a family once
    // begun goes first. A fast flight would otherwise leave its last child, and so all of it, for good.
    // Only the coarsest tiles come before, as nothing can stand in for them.
    const isBegun = (one: TileId) => tileChildren(tileParent(one)!).some((child) => this.sent.has(tileKey(child, ground.version)))
    want.missing = want.interest.cullBeyondHorizon
      ? [...new Set([...missing.filter(({ lod }) => lod === COARSEST_LEVEL), ...missing.filter(isBegun), ...missing])]
      : missing
    for (const one of want.missing) {
      if (want.turn.length === TURN) break
      if (this.canBuild(body, ground, one)) want.turn.push(one)
    }
    // With nothing to build, only a file, a dropped tile or a new interest can change the answer.
    want.stale = want.turn.length > 0

    const answer = { id, revision, tiles: cover.map((one) => tileKey(one, ground.version)), maxErrorRadians }
    const text = JSON.stringify(answer)
    if (text === want.lastCover) return
    want.lastCover = text
    this.reply({ type: 'cover', sequence: ++this.sequence, ...answer })
  }

  private build(ground: Ground, id: TileId): TerrainTile {
    const above = tileParent(id)
    const recall = (key: string) => {
      const tile = this.built.get(key)
      // To the end of the line.
      if (tile) {
        this.built.delete(key)
        this.built.set(key, tile)
      }
      return tile
    }
    const key = tileKey(id, ground.version)
    const tile = recall(key) ?? buildTile(ground, id, above && recall(tileKey(above, ground.version))!)
    this.built.set(key, tile)
    if (this.built.size > MAX_BUILT) this.built.delete(this.built.keys().next().value!)
    return tile
  }
}
