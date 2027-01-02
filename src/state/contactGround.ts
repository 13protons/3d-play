/** Keeps the ground that each craft can touch loaded ahead of it, and says when physics has to wait for it. */

import { toBodyFixed, type BodySpin } from '../sim/terrain/bodyFrame'
import { HeldGround } from '../sim/terrain/contact'
import type { TerrainInterest, TerrainTile } from '../sim/terrain/messages'
import { predictPath } from '../sim/terrain/path'
import { distanceToTile } from '../sim/terrain/select'
import type { BodyGround } from '../sim/types'
import { type Vec3, vec3Add, vec3Cross, vec3Scale, vec3Sub } from '../sim/vehicle/mat3'
import { cancelGround, terrain } from './terrain'

const interestOf = (craftId: string) => `contact:${craftId}`
/**
 * How far ahead ground is asked for. The finest must be there 5 s before the fastest impact, also at the 10x
 * warp allowed that low: this leaves the 25 s before that, 2.5 s of real time, to build it.
 */
const ASK_SECONDS = 30
/** Points 2 s apart are off the curved path by under 1 m on the Moon, well within the 60 m asked for around it. */
const ASK_STEPS = 15
/**
 * Seconds of flight past the wanted time that must have their ground too. A fast, shallow path can need more
 * tiles for them than the interest may hold, and would wait for good: once all it may hold is here, less will do.
 */
const SPARE_SECONDS = 1
const LEAST_SPARE_SECONDS = 1 / 64
const PATIENCE_MS = 500
/** Metres of height left for what the prediction does not know, like the bend of a path and a craft growing taller. */
const SPARE_HEIGHT = 10
/** Metres sideways that `HeldGround.ready` covers by itself. */
const SPARE_SIDE = 2
/** Metres of path looked at closely at once. */
const PIECE = 100
/** Metres an engine may push the craft off its prediction, at most; it stays inside the 60 m asked for. */
const MOST_DRIFT = 20
/**
 * Metres, beside the craft's height over or under it, that ground is kept for. Enough for a frame at 10x and 1.7 km/s
 * and the second to spare, down to 6 frames a second. No more, as looking through it costs a microsecond a tile. The
 * vehicle worker measures height from the reference radius, so to never lack what is held here it must keep more than
 * this and the Moon's deepest or highest ground, some 13 km, together.
 */
const KEEP_GROUND = 5000
/** Metres flown between two looks for ground to forget. */
const FORGET_EVERY = 1000
/** Between two tries to start a terrain worker. */
const RETRY_MS = 200
/** As a share of the radius: no ground is higher or deeper. Stands in for the bounds of a body that is not waited for. */
const LOOSEST_BOUND = 0.5

export interface GroundBody {
  id: string
  gm: number
  radius: number
  spin: BodySpin
}

/** A craft at a body, with positions from the body's centre that do not turn with it. */
export interface Craft {
  bodyId: string
  time: number
  position: Vec3
  velocity: Vec3
  /** Its thrust now, and the most its engine could give; both 0 with the engine off. */
  acceleration: Vec3
  maxAcceleration: number
  /** Height of its centre over its base. */
  clearance: number
  flying: boolean
}

interface ContactBody extends GroundBody {
  /** Bounds as the vehicle worker was told: loose ones until the true ones are known. */
  lowest: number
  highest: number
  known: boolean
  asked: boolean
  /** The true bounds, from when the terrain server says them until the vehicle worker is told. */
  late: { lowest: number; highest: number } | null
}

/** One body's ground around one craft. */
interface CraftGround {
  held: HeldGround
  /** What the vehicle worker has for the craft, the same as `held`. */
  sent: Map<string, TerrainTile>
  forgotAt: Vec3 | null
}

interface CraftContact {
  /** By body. */
  grounds: Map<string, CraftGround>
  spareSeconds: number
  /** Wall time since which all that may be held has not been enough. */
  patientSince: number | null
}

const bodies = new Map<string, ContactBody>()
const contacts = new Map<string, CraftContact>()

function contactOf(craftId: string): CraftContact {
  let contact = contacts.get(craftId)
  if (!contact) contacts.set(craftId, contact = { grounds: new Map(), spareSeconds: SPARE_SECONDS, patientSince: null })
  return contact
}

function groundOf(craftId: string, { id, radius, lowest, highest }: ContactBody): CraftGround {
  const { grounds } = contactOf(craftId)
  let ground = grounds.get(id)
  if (!ground) grounds.set(id, ground = { held: new HeldGround(id, radius, lowest, highest), sent: new Map(), forgotAt: null })
  return ground
}

const length = (v: Vec3) => Math.hypot(v[0], v[1], v[2])
const unit = (v: Vec3) => vec3Scale(v, 1 / length(v))
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

/** Waits for the bounds of the ground that craft are at. Other bodies are asked about once a craft gets there: opening one takes the terrain worker long. */
export async function openContact(wanted: GroundBody[], craftBodyIds: string[], isCurrent: () => boolean): Promise<void> {
  await Promise.all(wanted.map(async (body) => {
    const bounds = craftBodyIds.includes(body.id) ? await describe(body.id, isCurrent) : null
    if (!isCurrent()) return
    const { lowest, highest } = bounds ?? { lowest: -LOOSEST_BOUND * body.radius, highest: LOOSEST_BOUND * body.radius }
    bodies.set(body.id, { ...body, lowest, highest, known: bounds !== null, asked: bounds !== null, late: null })
  }))
}

async function describe(bodyId: string, isCurrent: () => boolean): Promise<{ lowest: number; highest: number } | null> {
  while (isCurrent()) {
    try {
      return await terrain().describe(bodyId)
    } catch {
      // Closed along with a screen that went away, or it could not start; the next `terrain()` is a new one.
      await wait(RETRY_MS)
    }
  }
  return null
}

/** What the vehicle worker's init needs to know of each body with ground. */
export function bodyGround(): BodyGround[] {
  return [...bodies.values()].map(toBodyGround)
}

/** The bodies whose true bounds came since the last call. The vehicle worker must be told before it is sent anywhere. */
export function lateBodyGround(): BodyGround[] {
  return [...bodies.values()].flatMap((body) => {
    if (!body.late) return []
    const { lowest, highest } = body.late
    // Nothing held is lost: without the true bounds `takeNew` holds nothing.
    Object.assign(body, { lowest, highest, known: true, late: null })
    for (const { grounds } of contacts.values()) grounds.delete(body.id)
    return [toBodyGround(body)]
  })
}

function toBodyGround({ id, spin, lowest, highest }: ContactBody): BodyGround {
  return [id, spin.rotationPhase, spin.axialTilt, lowest, highest]
}

/** Metres above the reference radius; 0 for a smooth body, and while it is not known. */
export function highestGround(bodyId: string | null): number {
  const body = bodies.get(bodyId ?? '')
  return body?.known ? body.highest : 0
}

/**
 * Waits for the finest ground right below or above a craft that is about to start among it, as a
 * start on the ground is placed by it. Gives what has come for the craft's surroundings.
 */
export async function startingGround(craftId: string, bodyId: string, position: Vec3, clearance: number, isCurrent: () => boolean): Promise<TerrainTile[]> {
  const body = bodies.get(bodyId)
  if (!body || length(position) > body.radius + body.highest) return []
  const eye = toBodyFixed(position, body.spin, 0)
  const [bottom, top] = [body.lowest, body.highest].map((height) => vec3Scale(unit(eye), body.radius + height))
  const tiles: TerrainTile[] = []
  for (;;) {
    want(craftId, body, eye, [{ position: bottom, secondsAhead: 0 }, { position: top, secondsAhead: 0 }], clearance)
    tiles.push(...takeNew(craftId, body, eye))
    if (groundOf(craftId, body).held.ready(bottom, top, clearance + SPARE_HEIGHT) !== 'missing') return tiles
    await wait(50)
    if (!isCurrent()) return []
  }
}

/** Asks for the ground a craft may reach, none while it is not known where that is, and gives what has come since the last call, for the vehicle worker. The server builds that of other craft than the player's last. */
export function lookAhead(craftId: string, craft: Craft | null, isPlayer = true): TerrainTile[] {
  const body = craft && bodies.get(craft.bodyId)
  if (!body) {
    cancelGround(interestOf(craftId))
    return []
  }
  if (!body.asked) {
    body.asked = true
    void describe(body.id, () => bodies.get(body.id) === body).then((late) => { body.late = late })
  }
  const { time, position, velocity, acceleration, flying } = craft
  const eye = toBodyFixed(position, body.spin, time)
  // Free fall would take a parked craft into the ground.
  want(craftId, body, eye, !flying ? [] : predictPath({
    position, velocity, acceleration, gm: body.gm, spin: body.spin, time,
    seconds: ASK_SECONDS, steps: ASK_STEPS, stopRadius: body.radius + body.lowest,
  }), craft.clearance, !isPlayer)
  return takeNew(craftId, body, eye)
}

/** Whether a body has ground that physics may have to wait for. */
export function hasGround(bodyId: string | null): boolean {
  return bodies.has(bodyId ?? '')
}

/** Whether all ground that the craft could touch on its way to a time, and a little after, is here. */
export function isGroundReady(craftId: string, craft: Craft, targetTime: number): boolean {
  const contact = contactOf(craftId)
  if (isWayHeld(craftId, craft, targetTime, SPARE_SECONDS)) contact.spareSeconds = SPARE_SECONDS
  else if (contact.spareSeconds === SPARE_SECONDS || !isWayHeld(craftId, craft, targetTime, contact.spareSeconds)) {
    const now = performance.now()
    if (terrain().isWhole(interestOf(craftId))) contact.patientSince ??= now
    else contact.patientSince = null
    if (contact.patientSince !== null && now - contact.patientSince >= PATIENCE_MS) {
      contact.patientSince = now
      contact.spareSeconds = Math.max(LEAST_SPARE_SECONDS, contact.spareSeconds / 2)
    }
    return false
  }
  contact.patientSince = null
  return true
}

function isWayHeld(craftId: string, craft: Craft, targetTime: number, spare: number): boolean {
  const body = bodies.get(craft.bodyId)
  if (!body) return true
  const { time, position, velocity, acceleration, maxAcceleration, flying } = craft
  const flight = Math.max(0, targetTime - time)
  // The engine may be turned, throttled or cut before the vehicle worker flies this.
  const drift = (length(acceleration) + maxAcceleration) / 2 * flight ** 2
  const clearance = craft.clearance + SPARE_HEIGHT + drift
  const seconds = flight + spare

  const distance = length(position)
  const ceiling = body.radius + body.highest + clearance
  const fastest = Math.sqrt(length(velocity) ** 2 + 2 * body.gm * Math.max(0, 1 / ceiling - 1 / distance))
    + (length(acceleration) + maxAcceleration) * seconds
  if (distance - fastest * seconds > ceiling) return true
  if (drift > MOST_DRIFT) return false
  const { held } = groundOf(craftId, body)

  // Pieces longer than 2 s cut the curve on the side of the body, which can only ask for too much.
  const path = flying
    ? predictPath({
        position, velocity, acceleration, gm: body.gm, spin: body.spin, time,
        seconds, steps: Math.min(50, Math.ceil(seconds / 2)), stopRadius: body.radius + body.lowest,
      }).map((point) => point.position)
    : Array<Vec3>(2).fill(toBodyFixed(position, body.spin, time))
  if (drift <= SPARE_SIDE) return isPathHeld(held, path, clearance)
  const up = unit(path[0])
  const east = unit(vec3Cross(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], up))
  const north = vec3Cross(up, east)
  const sides = [-drift, 0, drift]
  return sides.every((x) => sides.every((y) => {
    const aside = vec3Add(vec3Scale(east, x), vec3Scale(north, y))
    return isPathHeld(held, path.map((point) => vec3Add(point, aside)), clearance)
  }))
}

function isPathHeld(held: HeldGround, path: Vec3[], clearance: number): boolean {
  for (let i = 1; i < path.length; i++) {
    const [start, span] = [path[i - 1], vec3Sub(path[i], path[i - 1])]
    if (held.ready(start, path[i], clearance) !== 'missing') continue
    // A flight ends at the ground, so nothing is needed past where it is surely under it.
    // Only the first piece that lacks ground is looked at closely, as that is slow.
    const pieces = Math.ceil(length(span) / PIECE)
    for (let n = 0; n < pieces; n++) {
      const [from, to] = [n, n + 1].map((k) => vec3Add(start, vec3Scale(span, k / pieces)))
      if (held.ready(from, to, clearance) !== 'missing') continue
      const end = held.sweep(from, to, -clearance)
      return end !== null && held.ready(from, vec3Add(from, vec3Scale(vec3Sub(to, from), end.t)), clearance) !== 'missing'
    }
    if (!pieces) return false
  }
  return true
}

/** Withdraws the interests and forgets all ground. */
export function closeContact(): void {
  for (const craftId of contacts.keys()) cancelGround(interestOf(craftId))
  bodies.clear()
  contacts.clear()
}

function want(craftId: string, body: ContactBody, eye: Vec3, path: TerrainInterest['path'], clearance: number, last = false): void {
  terrain().want({
    id: interestOf(craftId), bodyId: body.id, eye, path,
    // `HeldGround.ready` wants ground below the craft, a quarter of its clearance to the side, and the tile past a corner.
    // Where coarse tiles meet, the way down to the finest alone takes 264 tiles.
    // shortcut: 400 did for parked craft up to 300 m high at their centre, at corners too; ask for more once any is taller
    maxErrorRadians: 0.1, finestWithin: Math.max(60, 40 + 1.1 * clearance), maxTiles: 400, cullBeyondHorizon: false, last,
  })
}

/** Holds the tiles of the craft's interest that are not held yet, and gives them. */
function takeNew(craftId: string, body: ContactBody, at: Vec3): TerrainTile[] {
  const ground = groundOf(craftId, body)
  if (!body.known) return []
  const altitude = length(at) - body.radius
  // Height from the tile itself: from the reference radius, high or deep ground right under the craft would be too far.
  const isNear = (tile: TerrainTile) => distanceToTile(at, tile.id, body.radius, tile)
    <= KEEP_GROUND + Math.max(0, altitude - tile.maxHeight, tile.minHeight - altitude)
  if (!ground.forgotAt || length(vec3Sub(at, ground.forgotAt)) > FORGET_EVERY) {
    ground.forgotAt = at
    // Anew rather than by `keepWithin`, which would take every distance a second time.
    ground.held = new HeldGround(body.id, body.radius, body.lowest, body.highest)
    for (const [key, tile] of ground.sent) {
      if (isNear(tile)) ground.held.add(tile)
      else ground.sent.delete(key)
    }
  }
  const fresh = terrain().covering(interestOf(craftId)).filter((tile) => tile.id.bodyId === body.id && !ground.sent.has(tile.key) && isNear(tile))
  for (const tile of fresh) {
    ground.sent.set(tile.key, tile)
    ground.held.add(tile)
  }
  return fresh
}
