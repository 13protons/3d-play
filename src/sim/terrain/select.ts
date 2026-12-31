import { CUBE_FACES, faceToDirection, tileChildren, warp } from './cube'
import type { CubeFace, TileId, Vec3 } from './cube'
import type { TerrainInterest, TerrainTile } from './messages'

export const COARSEST_LEVEL = 2
export const FINEST_LEVEL = 16

export type HeldTile = Pick<TerrainTile, 'heightError' | 'minHeight' | 'maxHeight'>
type HeightRange = Pick<HeldTile, 'minHeight' | 'maxHeight'>

export interface Selection {
  /** Every tile wanted, held or not: one over each spot of the body, so that a camera on its way out never sees a hole. */
  cover: TileId[]
  /**
   * The part of the cover not held yet, most urgent first. Tiles for the path and for the rest take
   * turns, and the path's always leads.
   */
  missing: TileId[]
  /** The error reached: the interest's own, or more when the budget ran out. Missing tiles are not counted. */
  maxErrorRadians: number
}

interface Candidate {
  id: TileId
  /** Counts candidates as they are added. */
  order: number
  tile: HeldTile | undefined
  /** Seconds until the path comes within `finestWithin`; Infinity if it never does. */
  neededIn: number
  /** The tile's error over its distance; until it is held, its parent's, by which it was asked for. */
  error: number
  step: number
}

/** What asked for a tile, in the order they are served. Without the coarsest there would be no ground at all. */
const STEP = { coarsest: 0, path: 1, error: 2, restOfPath: 3 }

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

/** Each face's own axes: along u, along v, and out through its middle. */
const FACE_AXES = Object.fromEntries(CUBE_FACES.map((face) => {
  const out = faceToDirection(face, 0, 0)
  const along = (edge: Vec3) => edge.map((value, i) => Math.round(value * Math.SQRT2 - out[i])) as Vec3
  return [face, [along(faceToDirection(face, 1, 0)), along(faceToDirection(face, 0, 1)), out]]
})) as Record<CubeFace, [Vec3, Vec3, Vec3]>

/** A point in its face's axes, and the direction inside the tile that is nearest to it. */
function nearestDirection(point: Vec3, { face, lod, x, y }: TileId): { local: Vec3; nearest: Vec3 } {
  const [alongU, alongV, out] = FACE_AXES[face]
  const local: Vec3 = [dot(point, alongU), dot(point, alongV), dot(point, out)]
  const [a, b, c] = local
  const length = Math.hypot(a, b, c)
  // On the plane one unit out, where the tile is a plain rectangle.
  const count = 2 ** lod
  const left = warp((x / count) * 2 - 1)
  const right = warp(((x + 1) / count) * 2 - 1)
  const top = warp((y / count) * 2 - 1)
  const bottom = warp(((y + 1) / count) * 2 - 1)
  if (c > 0 && a >= left * c && a <= right * c && b >= top * c && b <= bottom * c) {
    return { local, nearest: [a / length, b / length, c / length] }
  }

  let nearest: Vec3 = [0, 0, 1]
  let least = Infinity
  const consider = (u: number, v: number) => {
    const scale = 1 / Math.sqrt(u * u + v * v + 1)
    const gap = (u * scale * length - a) ** 2 + (v * scale * length - b) ** 2 + (scale * length - c) ** 2
    if (gap < least) {
      least = gap
      nearest = [u * scale, v * scale, scale]
    }
  }
  consider(left, top)
  consider(right, top)
  consider(left, bottom)
  consider(right, bottom)
  // An edge is part of a great circle. Its nearest point may lie between the corners, if on this side.
  for (const u of [left, right]) {
    const facing = a * u + c
    if (facing > 0) consider(u, clamp((b * (1 + u * u)) / facing, top, bottom))
  }
  for (const v of [top, bottom]) {
    const facing = b * v + c
    if (facing > 0) consider(clamp((a * (1 + v * v)) / facing, left, right), v)
  }
  return { local, nearest }
}

/** Metres from a point to the nearest place the tile's ground could be; 0 inside its volume. */
export function distanceToTile(point: Vec3, id: TileId, radius: number, { minHeight, maxHeight }: HeightRange): number {
  const { local, nearest } = nearestDirection(point, id)
  const reach = clamp(dot(local, nearest), radius + minHeight, radius + maxHeight)
  return Math.hypot(local[0] - nearest[0] * reach, local[1] - nearest[1] * reach, local[2] - nearest[2] * reach)
}

/** Gives back what it holds in order, the first first. */
class Heap<T> {
  private readonly items: T[] = []
  private readonly compare: (a: T, b: T) => number

  constructor(compare: (a: T, b: T) => number) {
    this.compare = compare
  }

  push(item: T): void {
    const { items, compare } = this
    let at = items.length
    while (at > 0) {
      const above = (at - 1) >> 1
      if (compare(item, items[above]) >= 0) break
      items[at] = items[above]
      at = above
    }
    items[at] = item
  }

  pop(): T | undefined {
    const { items, compare } = this
    const first = items[0]
    const last = items.pop()
    if (!items.length || last === undefined) return first
    let at = 0
    for (;;) {
      let below = 2 * at + 1
      if (below >= items.length) break
      if (below + 1 < items.length && compare(items[below + 1], items[below]) < 0) below++
      if (compare(last, items[below]) <= 0) break
      items[at] = items[below]
      at = below
    }
    items[at] = last
    return first
  }
}

/** Which tiles answer an interest, given those held. Run it again when missing ones arrive. */
export function selectTiles(
  { bodyId, eye, path: ahead, maxErrorRadians, finestWithin, maxTiles, cullBeyondHorizon, stretch = 1 }: TerrainInterest,
  { radius, lowest, highest }: { radius: number; lowest: number; highest: number },
  held: (id: TileId) => HeldTile | undefined,
): Selection {
  const track = [{ position: eye, secondsAhead: 0 }, ...ahead]
  // Room that ends the walk below in few steps when the path only grazes the limit.
  const margin = Math.max(1, finestWithin / 8)
  const globe = radius + lowest * stretch
  // How far round the body the highest ground can still show over the lowest, and a hair for rounding.
  const horizon = Math.acos(Math.min(1, globe / Math.hypot(...eye))) + Math.acos(globe / (radius + highest * stretch)) + 1e-6
  const farthest = Math.cos(horizon) * Math.hypot(...eye)

  const inSight = (id: TileId) => {
    if (!cullBeyondHorizon) return true
    const { local, nearest } = nearestDirection(eye, id)
    return dot(local, nearest) >= farthest
  }

  /** Walks the path, each time as far as it surely stays out of reach, so nothing between points is missed. */
  const neededIn = (id: TileId, range: HeightRange) => {
    let along = 0
    for (let i = 0; i < track.length; i++) {
      const from = track[i]
      const to = track[i + 1] ?? from
      const span = to.position.map((value, k) => value - from.position[k])
      const length = Math.hypot(...span)
      while (along <= length) {
        const t = length && along / length
        const point: Vec3 = [from.position[0] + span[0] * t, from.position[1] + span[1] * t, from.position[2] + span[2] * t]
        const outside = distanceToTile(point, id, radius, range) - finestWithin
        if (outside <= margin) return from.secondsAhead + (to.secondsAhead - from.secondsAhead) * t
        along += outside
      }
      along -= length
    }
    return Infinity
  }

  const onPath = ({ neededIn }: Candidate) => neededIn < Infinity
  const tooCoarse = ({ error }: Candidate) => error > maxErrorRadians
  const bySoonest = (a: Candidate, b: Candidate) => a.neededIn === b.neededIn ? 0 : a.neededIn - b.neededIn
  const byError = (a: Candidate, b: Candidate) => b.error - a.error

  const cover: TileId[] = []
  const missing: Candidate[] = []
  const open = new Set<Candidate>()
  let added = 0
  const wholeBody: HeldTile = { heightError: highest - lowest, minHeight: lowest, maxHeight: highest }
  const add = (id: TileId, step: number, parent?: Candidate) => {
    const tile = held(id)
    // The parent's heights hold for a tile that is not here yet.
    const known = tile ?? parent?.tile ?? wholeBody
    const needed = parent?.neededIn === Infinity ? Infinity : neededIn(id, known)
    const candidate: Candidate = {
      id,
      order: added++,
      tile,
      neededIn: needed,
      // Under a metre away counts as a metre, so that the error stays a number to compare.
      error: !tile && parent ? parent.error : known.heightError / Math.max(1, distanceToTile(eye, id, radius, known)),
      // A tile off the path, split off beside one on it, can wait for its error to ask.
      step: parent && needed === Infinity ? Math.max(step, STEP.error) : step,
    }
    if (!tile) missing.push(candidate)
    if (tile && id.lod < FINEST_LEVEL && (onPath(candidate) || tooCoarse(candidate)) && inSight(id)) open.add(candidate)
    else cover.push(id)
    return candidate
  }

  const count = 2 ** COARSEST_LEVEL
  for (const face of CUBE_FACES) {
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) {
        add({ bodyId, face, lod: COARSEST_LEVEL, x, y }, STEP.coarsest)
      }
    }
  }

  // Ties go to the one added first, which depends on nothing but the arguments.
  const split = (step: number, limit: number, wanted: (one: Candidate) => boolean, urgency: (a: Candidate, b: Candidate) => number) => {
    const queue = new Heap<Candidate>((a, b) => urgency(a, b) || a.order - b.order)
    for (const one of open) if (wanted(one)) queue.push(one)
    for (let parent = queue.pop(); parent; parent = queue.pop()) {
      const children = tileChildren(parent.id)
      if (cover.length + open.size - 1 + children.length > limit) return
      open.delete(parent)
      for (const child of children) {
        const candidate = add(child, step, parent)
        if (open.has(candidate) && wanted(candidate)) queue.push(candidate)
      }
    }
  }
  const pathFirst = (a: Candidate, b: Candidate) => bySoonest(a, b) || byError(a, b)
  // The path may take only half before the rest of the view has had its share, or a low, fast pass would take it all.
  split(STEP.path, maxTiles / 2, onPath, pathFirst)
  split(STEP.error, maxTiles, tooCoarse, byError)
  split(STEP.restOfPath, maxTiles, onPath, pathFirst)

  // Built in the order they were split, so that hardly any tile is built which the budget would drop later.
  const askedFor = (step: number) => missing.filter((one) => one.step === step).sort((a, b) =>
    (step === STEP.error ? 0 : bySoonest(a, b) || a.id.lod - b.id.lod) || byError(a, b))
  const path = askedFor(STEP.path)
  const beside = askedFor(STEP.error)
  // One of each, as a low, fast path alone can need more tiles than can be built.
  const inTurn = Array.from({ length: Math.max(path.length, beside.length) }, (_, i) => [...path.slice(i, i + 1), ...beside.slice(i, i + 1)]).flat()
  return {
    cover: [...cover, ...[...open].map(({ id }) => id)],
    missing: [...askedFor(STEP.coarsest), ...inTurn, ...askedFor(STEP.restOfPath)].map(({ id }) => id),
    maxErrorRadians: [...open].reduce((most, { error }) => Math.max(most, error), maxErrorRadians),
  }
}
