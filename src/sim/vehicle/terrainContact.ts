import { evaluateCurve, evaluateCurveVelocity } from '../curves'
import { fromBodyFixed, toBodyFixed, type BodySpin } from '../terrain/bodyFrame'
import { WALL, type HeldGround } from '../terrain/contact'
import type { TrajectoryCurve } from '../types'
import { type Vec3, vec3Add, vec3Cross, vec3Dot, vec3Scale, vec3Sub } from './mat3'
import type { SurfaceState } from './surfaceContact'

/** Ground steeper than 15° is a failed landing. */
const LEVEL_ENOUGH = Math.cos((15 * Math.PI) / 180)
/** Metres the straight pieces of a path may be off its curve. */
const PATH_PRECISION = 0.01
/** Metres to look on for the next contact, at first and at most, while a path that starts on the ground leaves it. */
const LIFT_OFF_STRIDE = 0.3
const LONGEST_STRIDE = 4
/** Metres of rounding allowed for between a craft held on the ground and the ground. */
const HELD_PRECISION = 1e-3
/** Metres above the ground at which a craft that was held on it has left it. */
const LEFT_GROUND = 0.01
/** Rounds to find a footing in: a craft at rest needs one or two, a new contact on tight ground most of them. */
const FOOTING_ROUNDS = 40
/** Radians between the last two normals that still count as one footing. */
const SETTLED = 0.01
/** Radians that rounding may turn a normal. */
const ROUNDING = 1e-5
/** Metres its centre may be under the ground and still climb out. */
const DEEPEST_LIFT_OFF = 1
/**
 * Metres, beside the craft's height over the reference radius, that ground is kept for. It must stay above what
 * `contactGround.ts` keeps and the deepest or highest ground together, as that never sends a tile twice.
 */
const KEEP_GROUND = 25_000
/** Metres flown between two looks for ground to forget. */
const FORGET_EVERY = 2_000

/** The ground of one body with relief. */
export interface Relief {
  held: HeldGround
  radius: number
  /** Metres over the radius; no ground is lower. */
  lowest: number
  spin: BodySpin
  /** Where ground was last forgotten. */
  forgotAt?: Vec3
  toldMissing?: boolean
  /** Whether the clock goes on without this ground, so that lacking it is no error. */
  mayLack?: boolean
}

/** Body-fixed; the velocity is over the turning ground. */
export interface GroundState {
  position: Vec3
  velocity: Vec3
}

/** What a craft stands on, body-fixed: its centre is at `point + normal × groundClearance`. */
export interface Footing {
  point: Vec3
  normal: Vec3
  /** Its finest ground has not come yet: until then this is a guess. */
  unseen?: boolean
}

export type GroundOutcome =
  /** `footing` while an engine too weak to lift the craft runs, and `held` where the ground then stopped it. */
  | { type: 'flying'; footing: Footing | null; held?: GroundState }
  | { type: 'landed' | 'crashed'; footing: Footing; time: number }

const length = (v: Vec3) => Math.hypot(v[0], v[1], v[2])

export function toGroundState({ spin }: Relief, position: Vec3, velocity: Vec3, time: number): GroundState {
  const fixed = toBodyFixed(position, spin, time)
  return {
    position: fixed,
    velocity: vec3Sub(toBodyFixed(velocity, spin, time), vec3Cross([0, spin.angularVelocity, 0], fixed)),
  }
}

export function fromGroundState({ spin }: Relief, { position, velocity }: GroundState, time: number): SurfaceState {
  return {
    position: fromBodyFixed(position, spin, time),
    velocity: fromBodyFixed(vec3Add(velocity, vec3Cross([0, spin.angularVelocity, 0], position)), spin, time),
  }
}

export function standingState({ point, normal }: Footing, clearance: number): GroundState {
  return { position: vec3Add(point, vec3Scale(normal, clearance)), velocity: [0, 0, 0] }
}

/** Forgets ground far from the craft, so that a long flight does not pile it up. */
export function forgetFarGround(relief: Relief, position: Vec3): void {
  if (relief.forgotAt && length(vec3Sub(position, relief.forgotAt)) < FORGET_EVERY) return
  relief.forgotAt = position
  relief.held.keepWithin(position, KEEP_GROUND + Math.max(0, length(position) - relief.radius))
}

/**
 * The footing of a craft that starts on or under the ground, or at rest at the body's reference radius.
 * A scenario may start one at rest on ground too steep to land on: that is no touchdown, so no crash.
 */
export function startFooting(relief: Relief, { position, velocity }: GroundState, clearance: number, speedThreshold: number): Footing | null {
  const altitude = length(position) - relief.radius
  const atReference = Math.abs(altitude) <= clearance + 1 && length(velocity) <= speedThreshold
  const ground = groundBelow(relief, position)
  if (!ground) {
    if (atReference) tellMissing(relief)
    return null
  }
  if (!atReference && length(position) - length(ground) > clearance) return null
  if (relief.held.ready(ground, liftOver(ground, 1), clearance) === 'missing') tellMissing(relief)
  const footing = stand(relief, liftOver(ground, clearance), clearance)?.footing
  // One that climbs out is put on top in its first step, as in flight.
  return footing && vec3Dot(velocity, footing.normal) <= speedThreshold ? footing : null
}

export function tooFast(velocity: Vec3, normal: Vec3, speedThreshold: number): boolean {
  const along = vec3Dot(velocity, normal)
  // Moving away is no impact.
  return -along > speedThreshold || length(vec3Sub(velocity, vec3Scale(normal, along))) > speedThreshold
}

/**
 * What the ground does to a craft that flew from `start` to `end`. `footing` is what it stood on
 * at the start, if anything.
 */
export function meetGround(
  relief: Relief,
  { start, end, startTime, endTime, clearance, thrustProducing, footing, speedThreshold }: {
    start: GroundState
    end: GroundState
    startTime: number
    endTime: number
    clearance: number
    thrustProducing: boolean
    footing: Footing | null
    speedThreshold: number
  },
): GroundOutcome {
  const touch = firstTouch(relief, start, end, startTime, endTime, clearance)
  if (touch) {
    const stance = stand(relief, touch.position, clearance) ?? { footing: upright(touch.point), steep: false }
    footing = stance.footing
    // Ground that arrived over a craft on its way up: no impact.
    if (touch.inside && vec3Dot(touch.velocity, footing.normal) > 0) return heldUp(footing, end.velocity, clearance)
    const crashed = touch.wall || tooFast(touch.velocity, footing.normal, speedThreshold) || stance.steep
    // Straight above where it hit, as this contact was found; square to a steep slope it would jump aside.
    if (crashed) return { type: 'crashed', footing: upright(touch.point), time: touch.time }
    if (!thrustProducing) return { type: 'landed', footing, time: touch.time }
    if (touch.inside) return heldUp(footing, end.velocity, clearance)
  }
  // A path that starts on the ground can still run into the side of something built, which would lift the craft onto it.
  const beneath = groundBelow(relief, end.position)
  if (beneath && length(beneath) - Math.max(length(start.position), length(end.position)) + clearance > WALL && relief.held.isBuiltOn(beneath)) {
    return { type: 'crashed', footing: upright(liftOver(end.position, -clearance)), time: endTime }
  }
  // Straight down, a sweep finds a slope only once the craft's foot is in it, and settling would lift the craft.
  if (!footing && isNear(relief, end.position, clearance)) footing = findFooting(relief, end.position, clearance)
  if (!footing) return { type: 'flying', footing: null }

  // Along the normal here, as the ground straight below a craft standing on a slope is farther than its clearance.
  const { normal } = footing
  const foot = vec3Sub(end.position, vec3Scale(normal, clearance))
  const above = heightAlong(relief, foot, normal)
  if (above === null) return { type: 'flying', footing: null }
  if (above > HELD_PRECISION || vec3Dot(end.velocity, normal) >= 0) {
    return { type: 'flying', footing: thrustProducing && above < LEFT_GROUND ? footing : null }
  }
  const stance = stand(relief, end.position, clearance, thrustProducing ? normal : undefined)
  if (!stance) return { type: 'flying', footing: null }
  const { footing: next, steep } = stance
  if (tooFast(end.velocity, normal, speedThreshold) || steep) return { type: 'crashed', footing: next, time: endTime }
  if (!thrustProducing) return { type: 'landed', footing: next, time: endTime }
  return heldUp(next, end.velocity, clearance)
}

/**
 * A wreck for a craft that fell through before its ground came and is now below all there can be, or null.
 * Deeper down the air gets too thick to fly through in time, and on its way up again it would pass for a lift-off.
 */
export function wreckBelowGround({ radius, lowest }: Relief, { position }: GroundState): Footing | null {
  if (length(position) > radius + lowest - DEEPEST_LIFT_OFF) return null
  return { ...upright(vec3Scale(position, radius / length(position))), unseen: true }
}

/** Moves an unseen footing onto the finest ground that is held there. */
export function seeFooting(relief: Relief, footing: Footing, clearance: number): Footing {
  const ground = groundBelow(relief, footing.point)
  return ground ? { ...upright(ground), unseen: relief.held.ready(ground, liftOver(ground, 1), clearance) === 'missing' } : footing
}

/** Under power on the ground: only the velocity into it is taken away. */
function heldUp(footing: Footing, velocity: Vec3, clearance: number): GroundOutcome {
  const into = Math.min(0, vec3Dot(velocity, footing.normal))
  return {
    type: 'flying',
    footing,
    held: { position: standingState(footing, clearance).position, velocity: vec3Sub(velocity, vec3Scale(footing.normal, into)) },
  }
}

/** Where a path first comes down on the ground, with the craft's centre `clearance` straight above it. */
function firstTouch(
  relief: Relief,
  start: GroundState,
  end: GroundState,
  startTime: number,
  endTime: number,
  clearance: number,
): (GroundState & { point: Vec3; time: number; inside: boolean; wall: boolean }) | null {
  const { held } = relief
  const seconds = endTime - startTime
  const mean = vec3Scale(vec3Sub(end.position, start.position), 1 / seconds)
  // The farthest a cubic with these end velocities can be from the straight line.
  const bend = (4 / 27) * seconds * (length(vec3Sub(start.velocity, mean)) + length(vec3Sub(end.velocity, mean)))
  if (held.ready(start.position, end.position, clearance + bend) === 'clear') return null

  const curve: TrajectoryCurve = {
    id: '', parentId: '', p0: start.position, v0: start.velocity, t0: 0, p1: end.position, v1: end.velocity, t1: seconds,
  }
  let stride = LIFT_OFF_STRIDE
  const pieces = Math.max(1, Math.ceil(Math.sqrt(bend / PATH_PRECISION)))
  for (let i = 1; i <= pieces; i++) {
    const until = (seconds * i) / pieces
    const to = evaluateCurve(curve, until)
    let since = (seconds * (i - 1)) / pieces
    if (held.ready(evaluateCurve(curve, since), to, clearance) === 'missing') tellMissing(relief)
    while (since < until) {
      const from = evaluateCurve(curve, since)
      const hit = held.sweep(from, to, clearance)
      if (!hit) break
      const time = since + (until - since) * hit.t
      const velocity = evaluateCurveVelocity(curve, time)
      // A path that starts on the ground and leaves it is a lift-off, unless the craft is right inside.
      const inside = hit.t === 0 && length(from) - length(hit.point) < -DEEPEST_LIFT_OFF
      if (hit.t > 0 || inside || vec3Dot(velocity, hit.normal) < 0) {
        return { position: liftOver(hit.point, clearance), velocity, point: hit.point, time: startTime + time, inside, wall: hit.wall }
      }
      const pieceLength = length(vec3Sub(to, from))
      if (pieceLength <= stride) break
      since += (until - since) * (stride / pieceLength)
      stride = Math.min(LONGEST_STRIDE, stride * 2)
    }
  }
  return null
}

/**
 * How a craft stands with its centre here: square to the ground its foot is on. On a bump or in a
 * hollow tighter than its clearance no spot fits, and in one hardly wider only a steep spot well aside.
 * Unless it slid there from its `known` normal, it then stands upright over the ground straight below.
 * A steep spot beside level ground does not wreck it. Slopes are measured over ±2 m.
 */
function stand(relief: Relief, centre: Vec3, clearance: number, known = upright(centre).normal): { footing: Footing; steep: boolean } | null {
  const below = footingAt(relief, centre)
  if (!below) return null
  const footing = findFooting(relief, centre, clearance, known)
  const steep = isSteep(below) && (!footing || isSteep(footing))
  const fits = footing && (steep || vec3Dot(footing.normal, known) > LEVEL_ENOUGH)
  return { footing: fits ? footing : upright(below.point), steep }
}

/**
 * The footing whose normal leads to a centre: beside the ground straight below it, on a slope. Null if
 * none settles. From the normal `known` before, a craft that has not moved gets the footing it had.
 */
function findFooting(relief: Relief, centre: Vec3, clearance: number, known = upright(centre).normal): Footing | null {
  let normal = known
  let turn = Infinity
  for (let round = 0; round < FOOTING_ROUNDS; round++) {
    const foot = vec3Sub(centre, vec3Scale(normal, clearance))
    const above = heightAlong(relief, foot, normal)
    const footing = above === null ? null : footingAt(relief, vec3Sub(foot, vec3Scale(normal, above)))
    if (!footing) return null
    const next = length(vec3Sub(footing.normal, normal))
    if (next < ROUNDING || (round === FOOTING_ROUNDS - 1 && next < SETTLED)) return footing
    // Rounds that turn it ever more would run off to the steep sides of a hollow.
    if (next > turn) return null
    turn = next
    normal = footing.normal
  }
  return null
}

function upright(point: Vec3): Footing {
  return { point, normal: vec3Scale(point, 1 / length(point)) }
}

function footingAt(relief: Relief, near: Vec3): Footing | null {
  const point = groundBelow(relief, near)
  return point && { point, normal: relief.held.normal(point) ?? upright(point).normal }
}

function heightAlong(relief: Relief, position: Vec3, normal: Vec3): number | null {
  const ground = groundBelow(relief, position)
  return ground && vec3Dot(vec3Sub(position, ground), normal)
}

/** The point on the ground straight below or above another. */
function groundBelow({ held, radius }: Relief, position: Vec3): Vec3 | null {
  const height = held.height(position)
  return height === null ? null : vec3Scale(position, (radius + height) / length(position))
}

/** Whether the foot of a craft could be in ground of up to 30°, though its centre is over the clearance. */
function isNear(relief: Relief, position: Vec3, clearance: number): boolean {
  const ground = groundBelow(relief, position)
  return ground !== null && length(position) - length(ground) < clearance / Math.cos(Math.PI / 6) + LEFT_GROUND
}

function liftOver(ground: Vec3, clearance: number): Vec3 {
  return vec3Scale(ground, 1 + clearance / length(ground))
}

function isSteep({ point, normal }: Footing): boolean {
  return vec3Dot(point, normal) < LEVEL_ENOUGH * length(point)
}

/** The finest ground held is used instead. An error only for the player's craft, as the clock should have waited for its ground. */
function tellMissing(relief: Relief): void {
  if (relief.toldMissing || relief.mayLack) return
  relief.toldMissing = true
  console.error('Ground under the craft is missing, using the finest that is held')
}
