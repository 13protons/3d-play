import { tileAt, tileKey, tileParent } from './cube'
import type { TileId, Vec3 } from './cube'
import type { TerrainTile } from './messages'
import { distanceToTile, FINEST_LEVEL } from './select'
import { heightAt, pointSpacing, standingAt, TILE_SEGMENTS, tilePoint } from './tile'

/** Metres either side over which the slope is measured. */
const SLOPE_REACH = 2
/** Share of its clearance that a craft's foot is off to the side of its centre, on the steepest ground it can land on: sin 15°. */
const FOOT_ASIDE = 0.26
/**
 * Metres to move on when rounding leaves a path on the edge of the tile it has just crossed, and
 * metres sideways over an edge that do not count as crossing it. Up to this much of a neighbour
 * tile is passed unchecked, so a contact can be found up to 0.1 m late along the path. Along an
 * edge, a graze no deeper than the ground rises over 0.1 m can be missed.
 */
const NUDGE = 0.1
/** Metres along the path to which a contact is found. */
const CONTACT_PRECISION = 1e-4
/** Metres a craft's foot is below the top where it first touches the side of something built, and not ground. */
const WALL = 1

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
/** a + b × scale */
const plus = (a: Vec3, b: Vec3, scale: number): Vec3 => [a[0] + b[0] * scale, a[1] + b[1] * scale, a[2] + b[2] * scale]
const unit = (a: Vec3): Vec3 => {
  const length = Math.hypot(...a) || 1
  return [a[0] / length, a[1] / length, a[2] / length]
}

/** Planes through the body's centre and a tile's left, bottom, right and top edges, facing into the tile. */
function edgePlanes(id: TileId): Vec3[] {
  const corners = [[0, 0], [0, TILE_SEGMENTS], [TILE_SEGMENTS, TILE_SEGMENTS], [TILE_SEGMENTS, 0]]
    .map(([column, row]) => tilePoint(id, column, row))
  return corners.map((corner, i) => unit(cross(corner, corners[(i + 1) % 4])))
}

/** Part of a path, from `start` to `end` in 0–1, that is low enough to touch what one tile covers, finer ground included. */
interface LowStretch {
  tile: TerrainTile | null
  start: number
  end: number
  edges: Vec3[]
}

/** The ground tiles that one body's contact is checked against. Positions are body-fixed metres from its centre. */
export class HeldGround {
  private readonly tiles = new Map<string, TerrainTile>()
  private readonly bodyId: string
  private readonly radius: number
  private readonly highest: number

  constructor(bodyId: string, radius: number, _lowest: number, highest: number) {
    this.bodyId = bodyId
    this.radius = radius
    this.highest = highest
  }

  add(tile: TerrainTile): void {
    this.tiles.set(tileKey(tile.id, ''), tile)
  }

  /** Forget tiles farther than this from a body-fixed point. */
  keepWithin(point: Vec3, distance: number): void {
    for (const [key, tile] of this.tiles) {
      if (distanceToTile(point, tile.id, this.radius, tile) > distance) this.tiles.delete(key)
    }
  }

  /** Height of the drawn triangle in the finest tile held there, or of what is built on it; null without one. */
  height(direction: Vec3): number | null {
    const tile = this.finest(tileAt(this.bodyId, direction, FINEST_LEVEL))
    return tile && standingAt(tile, direction, this.radius)
  }

  /** The way straight out of the ground, from its slope over ±2 m; null if a tile it needs is not held. What is built is level, up to its edge. */
  normal(direction: Vec3): Vec3 | null {
    const up = unit(direction)
    if (this.isBuiltOn(up)) return up
    const a = unit(cross(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], up))
    const b = cross(up, a)
    const ground: Vec3[] = []
    for (const [axis, side] of [[a, 1], [a, -1], [b, 1], [b, -1]] as const) {
      const beside = unit(plus(up, axis, side * SLOPE_REACH / this.radius))
      const tile = this.finest(tileAt(this.bodyId, beside, FINEST_LEVEL))
      if (!tile) return null
      ground.push(plus([0, 0, 0], beside, this.radius + heightAt(tile, beside)))
    }
    return unit(cross(plus(ground[0], ground[1], -1), plus(ground[2], ground[3], -1)))
  }

  /**
   * Whether the straight path can be swept. 'clear': it cannot touch. 'held': the finest ground is
   * here wherever it could, and for the slope a craft would stand on there. 'missing': wait for tiles,
   * or the path is not made of finite numbers.
   */
  ready(from: Vec3, to: Vec3, clearance: number): 'clear' | 'held' | 'missing' {
    if (![...from, ...to].every(Number.isFinite)) return 'missing'
    let answer: 'clear' | 'held' = 'clear'
    const margin = SLOPE_REACH + clearance * FOOT_ASIDE + NUDGE
    for (const { tile, start, end, edges } of this.lowStretches(from, to, clearance)) {
      if (tile?.id.lod !== FINEST_LEVEL) return 'missing'
      const ends = [start, end].map((t) => pointAt(from, to, t))
      // At a corner this may ask for one tile more than the slope needs, as it takes both ends together.
      const [left, bottom, right, top] = edges.map((edge) => ends.some((point) => dot(edge, point) < margin))
      for (const across of [left && -1, 0, right && 1]) {
        for (const down of [top && -1, 0, bottom && 1]) {
          if (across === false || down === false || (!across && !down)) continue
          const middle = TILE_SEGMENTS / 2
          const beside = tilePoint(tile.id, middle + across * (middle + 1), middle + down * (middle + 1))
          if (!this.tiles.has(tileKey(tileAt(this.bodyId, beside, FINEST_LEVEL), ''))) return 'missing'
        }
      }
      answer = 'held'
    }
    return answer
  }

  /**
   * Where the straight path first comes within `clearance` metres above the ground, measured
   * straight down. `t` runs from 0 to 1, and `point` is on the ground. A path that starts that low,
   * or under the ground, answers `t` 0 wherever it heads. Ask `ready` first: this reads whatever
   * tiles are held, passes through where there are none, and calls ground flat if its slope is not held.
   * Flying into the `wall` of something built, `point` is the craft's foot beside it.
   */
  sweep(from: Vec3, to: Vec3, clearance: number): { t: number; point: Vec3; normal: Vec3; wall: boolean } | null {
    const length = Math.hypot(...plus(to, from, -1))
    const touches = (t: number) => {
      const point = pointAt(from, to, t)
      const height = this.height(point)
      return height !== null && Math.hypot(...point) - this.radius - height <= clearance
    }
    // shortcut: may miss a corner thinner than 0.3 m, upgrade with legs in stage 4
    const step = pointSpacing(this.radius, FINEST_LEVEL) / 4
    for (const { start, end } of this.lowStretches(from, to, clearance)) {
      const steps = Math.max(1, Math.ceil((end - start) * length / step))
      let above = start
      for (let i = 0; i <= steps; i++) {
        let t = start + (end - start) * i / steps
        if (!touches(t)) {
          above = t
          continue
        }
        while ((t - above) * length > CONTACT_PRECISION) {
          const middle = (above + t) / 2
          if (touches(middle)) t = middle
          else above = middle
        }
        const at = pointAt(from, to, t)
        const up = unit(at)
        const [top, foot] = [this.radius + this.height(up)!, Math.hypot(...at) - clearance]
        const wall = t > 0 && top - foot > WALL && this.isBuiltOn(up)
        return { t, point: plus([0, 0, 0], up, wall ? foot : top), normal: this.normal(up) ?? up, wall }
      }
    }
    return null
  }

  /** Whether a craft there stands on something built, and not on the ground. */
  private isBuiltOn(direction: Vec3): boolean {
    const tile = this.finest(tileAt(this.bodyId, direction, FINEST_LEVEL))
    return tile !== null && standingAt(tile, direction, this.radius) > heightAt(tile, direction)
  }

  /** The finest tile held over a cell of the finest level. */
  private finest(cell: TileId): TerrainTile | null {
    for (let id: TileId | null = cell; id; id = tileParent(id)) {
      const tile = this.tiles.get(tileKey(id, ''))
      if (tile) return tile
    }
    return null
  }

  /**
   * Walks the path from edge to edge of the tiles under it. A tile's ceiling holds for all finer
   * ground in it, so whatever is above that is passed over in one step.
   */
  private *lowStretches(from: Vec3, to: Vec3, clearance: number): Generator<LowStretch> {
    const span = plus(to, from, -1)
    const lengthSquared = dot(span, span)
    const nearest = lengthSquared && -dot(from, span) / lengthSquared
    const closest = Math.hypot(...pointAt(from, to, nearest))
    /** The part of the path that is no higher than this over the reference radius. */
    const below = (height: number): [number, number] | null => {
      const reach = this.radius + height + clearance
      if (closest >= reach) return null
      const half = Math.sqrt((reach - closest) * (reach + closest) / lengthSquared)
      const [start, end] = [Math.max(0, nearest - half), Math.min(1, nearest + half)]
      return start <= end ? [start, end] : null
    }

    const whole = below(this.highest)
    if (!whole) return
    let t = whole[0]
    const end = whole[1]
    do {
      const point = pointAt(from, to, t)
      const cell = tileAt(this.bodyId, point, FINEST_LEVEL)
      const tile = this.finest(cell)
      const range = tile ? below(tile.maxHeight) : whole
      const low = range !== null && range[0] <= t && t <= range[1]
      const edges = edgePlanes(tile?.id ?? cell)
      let next = end
      if (range && range[low ? 1 : 0] >= t) next = Math.min(next, range[low ? 1 : 0])
      for (const edge of edges) {
        const rate = dot(edge, span)
        // Along an edge the drift across it is mere rounding, and would be walked a nudge at a time.
        if (-rate * (end - t) > NUDGE) next = Math.min(next, t - dot(edge, point) / rate)
      }
      if (next <= t) next = Math.min(end, t + NUDGE / Math.sqrt(lengthSquared))
      if (low) yield { tile, start: t, end: next, edges }
      t = next
    } while (t < end)
  }
}

/** The point a share `t` of the way along a straight path. */
function pointAt(from: Vec3, to: Vec3, t: number): Vec3 {
  return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t]
}
