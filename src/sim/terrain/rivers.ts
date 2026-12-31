import { tileAt, tileEdgeMeters, tileKey } from './cube'
import type { TileId, Vec3 } from './cube'
import { tilePoint, TILE_SEGMENTS } from './tile'

/** Metres past the water's edge where the ground is as it would be without the river. */
const VALLEY = 2500
/** Tiles of this level, some 40 km wide, each know which stretches of river can reach them. */
const CELL_LOD = 8
/** A bend's length: this many times the river's width, and at least this many metres. */
const BEND = 11
const SHORTEST_BEND = 2000
/** How far the small and the large bends swing out, in lengths of a small one. */
const SWING = 0.26
const WIDE_SWING = 0.32
/** Straight pieces to a small bend. */
const PIECES = 48
/** Points of its rough course over which a river turns to meet the one it joins. */
const MEETING = 4
/** Metres of ground above the sea over which a river's water comes down to it. */
const DELTA = 5

const smooth = (t: number) => { const x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x) }
const unit = ([x, y, z]: Vec3): Vec3 => { const length = Math.hypot(x, y, z); return [x / length, y / length, z / length] }
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const depthOf = (width: number) => 3 + width / 100

interface Course {
  count: number
  joins: number
  joinsAt: number
  /** Unit directions, and for each point metres of width and of water level, and small bends since the source. */
  points: Vec3[]
  widths: number[]
  levels: number[]
  bends: number[]
  phases: number[]
}

interface Stretch {
  course: number
  /** Its rough course runs from this point to the next. */
  from: number
  /** Where it bends, once asked for: x, y, z in metres, half the width, and the water level, for each point. */
  line?: Float64Array
  middle: Vec3
  /** Metres from the middle that hold all of it, its valley too. */
  reach: number
}

export interface River {
  /** Height of the bed, bank or valley. */
  bed: number
  /** Height of the water there; drawn only where the bed is lower. */
  water: number
  /** Metres to the water's edge, negative in it. */
  aside: number
}

export interface Rivers {
  /** The ground with the rivers in it, or null out of their reach. `coast` is asked for the height of the mapped ground. */
  carve(direction: Vec3, smallestFeature: number, land: number, coast: () => number): River | null
  /** The lowest bed, highest bank and widest water that can touch a tile, all detail included; null without any. */
  reaching(id: TileId): { lowest: number; highest: number; widest: number } | null
}

/** A river is drawn on tiles whose points are close enough to hold it together. */
export const drawnRiver = (width: number, smallestFeature: number) => width >= 0.75 * smallestFeature

/**
 * Bends rough courses into rivers, a stretch at a time when ground near it is first asked for, and lays valleys for them.
 * `data` is what scripts/earth-maps/rivers.mjs writes.
 */
export function openRivers(bodyId: string, radius: number, seed: number, data: Int16Array): Rivers {
  const courses: Course[] = []
  for (let at = 1; at < data.length;) {
    const [count, joins, joinsAt] = data.subarray(at, at += 3)
    const course: Course = { count, joins, joinsAt, points: [], widths: [], levels: [], bends: [0], phases: [] }
    for (let i = 0; i < count; i++) {
      const [lat, lon, width, level] = data.subarray(at, at += 4)
      const [north, east] = [lat / 32767 * Math.PI / 2, lon / 32767 * Math.PI]
      course.points.push([Math.cos(north) * Math.cos(east), Math.sin(north), -Math.cos(north) * Math.sin(east)])
      course.widths.push(width)
      course.levels.push(level / 2)
    }
    for (let i = 1; i < count; i++) course.bends.push(course.bends[i - 1] + apart(course.points[i - 1], course.points[i]) * radius / bendOf(course.widths[i - 1], course.widths[i]))
    for (let i = 0; i < 4; i++) course.phases.push(2 * Math.PI * chance(seed + i, courses.length))
    courses.push(course)
  }

  /** Where a course really runs, in metres, a share `t` of the way from one point to the next. */
  function bent({ count, joins, joinsAt, points, widths, bends, phases }: Course, i: number, t: number): Vec3 {
    const last = count - 1
    const [a, b, c, d] = [i - 1, i, i + 1, i + 2].map((n) => points[Math.max(0, Math.min(last, n))])
    const at = [0, 1, 2].map((k) => b[k] + 0.5 * t * (c[k] - a[k] + t * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + t * (3 * (b[k] - c[k]) + d[k] - a[k])))) as Vec3
    const way = [0, 1, 2].map((k) => c[k] - a[k] + t * (2 * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) + t * 3 * (3 * (b[k] - c[k]) + d[k] - a[k]))) as Vec3
    const next = Math.min(last, i + 1)
    const turns = 2 * Math.PI * (bends[i] + t * (bends[next] - bends[i]))
    const size = SWING * Math.sin(turns + phases[0] + 1.2 * Math.sin(0.37 * turns + phases[1])) * (0.6 + 0.4 * Math.sin(0.23 * turns + phases[2]))
      + WIDE_SWING * Math.sin(0.31 * turns + phases[3])
    const swing = size * bendOf(widths[i], widths[next]) / radius
    const aside = unit(cross(at, way))
    // Onto the river it joins, from its last points.
    const meets = joins < 0 ? 0 : smooth((i + t - Math.max(0, last - MEETING)) / Math.min(MEETING, last))
    const place = unit(at.map((value, k) => value + aside[k] * swing * (1 - meets)) as Vec3)
    if (!meets) return place.map((value) => value * radius) as Vec3
    const end = bent(courses[joins], joinsAt, 0)
    return unit(place.map((value, k) => value * radius + meets * (end[k] - points[last][k] * radius)) as Vec3).map((value) => value * radius) as Vec3
  }

  const cells = new Map<string, Stretch[]>()
  /** What reaches a tile no finer than the cells. */
  const bounds = new Map<string, { lowest: number; highest: number; widest: number }>()
  courses.forEach((course, index) => {
    for (let from = 0; from + 1 < course.count; from++) {
      const ends = [from, from + 1].map((i) => bent(course, i, 0))
      const middle = ends[0].map((value, k) => (value + ends[1][k]) / 2) as Vec3
      const width = Math.max(course.widths[from], course.widths[from + 1])
      // Between its ends it swings no farther than the bends' full size, each way.
      const reach = apart(ends[0], ends[1]) / 2 + 2 * (SWING + WIDE_SWING) * bendOf(width, width) + width / 2 + VALLEY
      const stretch: Stretch = { course: index, from, middle, reach }
      const up = unit(middle)
      const east = unit(cross(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], up))
      const north = cross(up, east)
      const found = new Set<string>()
      const [low, high] = [course.levels[from + 1], course.levels[from]]
      // The circle that holds it is smaller than a cell, so whatever cell it touches holds one of these.
      for (const ring of [0, 1.1]) {
        for (let i = 0; i < (ring ? 8 : 1); i++) {
          const angle = i * Math.PI / 4
          let id = tileAt(bodyId, up.map((value, k) => value * radius + ring * reach * (Math.cos(angle) * east[k] + Math.sin(angle) * north[k])) as Vec3, CELL_LOD)
          const key = tileKey(id, '')
          if (found.has(key)) continue
          found.add(key)
          const held = cells.get(key)
          if (held) held.push(stretch)
          else cells.set(key, [stretch])
          for (;;) {
            const upper = tileKey(id, '')
            const all = bounds.get(upper) ?? { lowest: Infinity, highest: -Infinity, widest: 0 }
            // Water may lie as low as the sea near the coast.
            bounds.set(upper, { lowest: Math.min(all.lowest, (low < 50 ? 0 : low) - depthOf(width)), highest: Math.max(all.highest, high + bank(VALLEY)), widest: Math.max(all.widest, width) })
            if (id.lod === 0) break
            id = { ...id, lod: id.lod - 1, x: id.x >> 1, y: id.y >> 1 }
          }
        }
      }
    }
  })

  function lineOf(stretch: Stretch): Float64Array {
    if (stretch.line) return stretch.line
    const course = courses[stretch.course]
    const { from } = stretch
    const { widths, levels, bends } = course
    const pieces = Math.max(2, Math.ceil((bends[from + 1] - bends[from]) * PIECES))
    const line = new Float64Array((pieces + 1) * 5)
    for (let n = 0; n <= pieces; n++) {
      const t = n / pieces
      line.set(bent(course, from, t), n * 5)
      line[n * 5 + 3] = (widths[from] + t * (widths[from + 1] - widths[from])) / 2
      line[n * 5 + 4] = levels[from] + t * (levels[from + 1] - levels[from])
    }
    return stretch.line = line
  }

  /** The nearest place of a stretch: metres to the water's edge, half the width and the level there. */
  const near = { aside: 0, half: 0, level: 0 }
  function nearest(line: Float64Array, x: number, y: number, z: number): typeof near {
    let best = Infinity
    let piece = 0
    for (let i = 0; i < line.length; i += 5) {
      const distance = (line[i] - x) ** 2 + (line[i + 1] - y) ** 2 + (line[i + 2] - z) ** 2
      if (distance < best) [best, piece] = [distance, i]
    }
    // On one of the two pieces that meet at the nearest point.
    let [closest, at, share] = [Infinity, 0, 0]
    for (const i of [piece - 5, piece]) {
      if (i < 0 || i + 5 >= line.length) continue
      const [ax, ay, az] = [line[i + 5] - line[i], line[i + 6] - line[i + 1], line[i + 7] - line[i + 2]]
      const [px, py, pz] = [x - line[i], y - line[i + 1], z - line[i + 2]]
      const t = Math.max(0, Math.min(1, (ax * px + ay * py + az * pz) / (ax * ax + ay * ay + az * az || 1)))
      const distance = (px - t * ax) ** 2 + (py - t * ay) ** 2 + (pz - t * az) ** 2
      if (distance < closest) [closest, at, share] = [distance, i, t]
    }
    near.half = line[at + 3] + share * (line[at + 8] - line[at + 3])
    near.level = line[at + 4] + share * (line[at + 9] - line[at + 4])
    near.aside = Math.sqrt(closest) - near.half
    return near
  }

  return {
    carve(direction, smallestFeature, land, coast) {
      const stretches = cells.get(tileKey(tileAt(bodyId, direction, CELL_LOD), ''))
      if (!stretches) return null
      const scale = radius / Math.hypot(...direction)
      const [x, y, z] = [direction[0] * scale, direction[1] * scale, direction[2] * scale]
      let aside = VALLEY
      let half = 0
      let sum = 0
      let level = 0
      for (const stretch of stretches) {
        const { middle, reach } = stretch
        if ((middle[0] - x) ** 2 + (middle[1] - y) ** 2 + (middle[2] - z) ** 2 > reach ** 2) continue
        const found = nearest(lineOf(stretch), x, y, z)
        if (found.aside >= VALLEY || !drawnRiver(2 * found.half, smallestFeature)) continue
        // Between two rivers the level goes from the one's to the other's.
        const weight = (1 - found.aside / VALLEY) ** 2 / (Math.max(0, found.aside) + 5) ** 3
        sum += weight
        level += weight * found.level
        if (found.aside < aside) [aside, half] = [found.aside, found.half]
      }
      if (!sum) return null
      const inland = smooth(coast() / DELTA)
      const water = level / sum * inland
      const profile = water + (aside < 0 ? -depthOf(2 * half) * (1 - (1 + aside / half) ** 2) : bank(aside))
      const share = 1 - smooth((aside - 100) / (VALLEY - 100))
      // It digs anywhere, but raises no banks out of the sea.
      return { bed: land + (profile - land) * (profile < land ? share : share * inland), water, aside }
    },
    reaching(id) {
      if (id.lod <= CELL_LOD) return bounds.get(tileKey(id, '')) ?? null
      const up = id.lod - CELL_LOD
      const stretches = cells.get(tileKey({ ...id, lod: CELL_LOD, x: id.x >> up, y: id.y >> up }, ''))
      if (!stretches) return null
      const [x, y, z] = unit(tilePoint(id, TILE_SEGMENTS / 2, TILE_SEGMENTS / 2)).map((value) => value * radius)
      const around = 0.75 * tileEdgeMeters(radius, id.lod)
      const found = { lowest: Infinity, highest: -Infinity, widest: 0 }
      for (const stretch of stretches) {
        const { middle, reach } = stretch
        if (Math.hypot(middle[0] - x, middle[1] - y, middle[2] - z) > reach + around) continue
        if (nearest(lineOf(stretch), x, y, z).aside > VALLEY + around) continue
        const { levels, widths } = courses[stretch.course]
        const [high, low] = [levels[stretch.from], levels[stretch.from + 1]]
        const width = Math.max(widths[stretch.from], widths[stretch.from + 1])
        found.lowest = Math.min(found.lowest, (low < 50 ? 0 : low) - depthOf(width))
        found.highest = Math.max(found.highest, high + bank(VALLEY))
        found.widest = Math.max(found.widest, width)
      }
      return found.widest ? found : null
    },
  }
}

/** Metres of the banks above the water: a beach, then land that hardly rises. */
function bank(aside: number): number {
  return Math.min(4, aside * 0.03) + aside * 0.002
}

function bendOf(from: number, to: number): number {
  return Math.max(SHORTEST_BEND, BEND * (from + to) / 2)
}

function apart(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/** 0 to 1, the same for the same numbers. */
function chance(seed: number, index: number): number {
  let bits = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(index + 1, 0xc2b2ae35)
  bits = Math.imul(bits ^ (bits >>> 15), 0x2c1b3c6d)
  bits = Math.imul(bits ^ (bits >>> 12), 0x297a2d39)
  return ((bits ^ (bits >>> 15)) >>> 0) / 2 ** 32
}
