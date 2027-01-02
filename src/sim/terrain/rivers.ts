import { CUBE_FACES, tileAt, tileEdgeMeters, tileParent } from './cube'
import type { TileId, Vec3 } from './cube'
import { tilePoint, TILE_SEGMENTS } from './tile'

/** Metres past the water's edge where the ground is as it would be without the river. */
const VALLEY = 2500
/** The same for a lake, in its radii, and at least this many metres. */
const HOLLOW = 0.6
const LEAST_HOLLOW = 500
/** A lake's shore wanders by waves this long and this high, in its radii, from three sides each. */
const SHORE_WAVES = [[1.7, 0.2], [0.8, 0.1], [0.35, 0.05]]
/** Metres; the shore of a larger lake wanders no farther than this one's. */
const WANDERING = 8000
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

/**
 * Points of a circle around what has to be in a cell, in its radii. When all of the first `SURE` lie in one cell, so does
 * it. Otherwise the corner of another cell can reach in between them, and it takes the rest.
 */
const AROUND = [[1.1, 8], [1.1, 32], [0.8, 32], [0.4, 32]].flatMap(([ring, points]) => Array.from({ length: points }, (_, i) => [ring * Math.cos(i * 2 * Math.PI / points), ring * Math.sin(i * 2 * Math.PI / points)]))
const SURE = 8
/** A tile no finer than the cells, as a number: one is asked for at every point of ground, and a text would take far longer. */
const cellKey = ({ face, lod, x, y }: TileId) => (((CUBE_FACES.indexOf(face) * 16 + lod) * 256) + x) * 256 + y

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

interface Water {
  middle: Vec3
  /** Metres from the middle that hold all of it, its valley too. */
  reach: number
  /** Metres past its edge that its valley ends. */
  valley: number
  /** Metres across. */
  width: number
  low: number
  high: number
}

interface Stretch extends Water {
  course: number
  /** Its rough course runs from this point to the next. */
  from: number
  /** Where it bends, once asked for: x, y, z in metres, half the width, and the water level, for each point. */
  line?: Float64Array
}

interface Lake extends Water {
  /** For each wave of its shore: radians per metre along x, y and z, radians at the middle, and metres. */
  waves: Float64Array
}

export interface River {
  /** Height of the bed, bank or valley. */
  bed: number
  /** Height of the water there; drawn only where the bed is lower. */
  water: number
  /** Metres to the water's edge, negative in it. */
  aside: number
}

export interface Reaching {
  lowest: number
  highest: number
  /** The widest of each size, a size being twice the one before; some are missing or 0. */
  widths: number[]
}

export interface Rivers {
  /** The ground with the rivers and lakes in it, or null out of their reach. `coast` is asked for the height of the mapped ground. */
  carve(direction: Vec3, smallestFeature: number, land: number, coast: () => number): River | null
  /** The lowest bed and highest bank that can touch a tile, all detail included, and widths of water there; null without any. */
  reaching(id: TileId): Reaching | null
}

/** A river is drawn on tiles whose points are close enough to hold it together. */
export const drawnRiver = (width: number, smallestFeature: number) => width >= 0.75 * smallestFeature

/**
 * Bends rough courses into rivers, a stretch at a time when ground near it is first asked for, and lays valleys for them.
 * `data` is what scripts/earth-maps/rivers.mjs writes, and `lakes` what lakes.mjs beside it does: for each lake its
 * latitude and longitude as for rivers, tens of metres of radius, and half metres of level.
 */
export function openRivers(bodyId: string, radius: number, seed: number, data: Int16Array, lakes = new Int16Array()): Rivers {
  const courses: Course[] = []
  for (let at = 1; at < data.length;) {
    const [count, joins, joinsAt] = data.subarray(at, at += 3)
    const course: Course = { count, joins, joinsAt, points: [], widths: [], levels: [], bends: [0], phases: [] }
    for (let i = 0; i < count; i++) {
      const [lat, lon, width, level] = data.subarray(at, at += 4)
      course.points.push(directionOf(lat, lon))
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

  const cells = new Map<number, { id: TileId; waters: (Stretch | Lake)[] }>()
  /** What reaches a tile no finer than the cells. */
  const bounds = new Map<number, Reaching>()
  function settle(water: Stretch | Lake): void {
    const { middle: [x, y, z], reach } = water
    const up = unit(water.middle)
    const east = unit(cross(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], up))
    const north = cross(up, east)
    const found: number[] = []
    for (let i = 0; i < AROUND.length; i++) {
      if (i === SURE && found.length === 1) break
      const a = reach * AROUND[i][0]
      const b = reach * AROUND[i][1]
      const id = tileAt(bodyId, [x + a * east[0] + b * north[0], y + a * east[1] + b * north[1], z + a * east[2] + b * north[2]], CELL_LOD)
      const key = cellKey(id)
      if (found.includes(key)) continue
      found.push(key)
      const held = cells.get(key)
      if (held) held.waters.push(water)
      else cells.set(key, { id, waters: [water] })
    }
  }
  courses.forEach((course, index) => {
    let end = bent(course, 0, 0)
    for (let from = 0; from + 1 < course.count; from++) {
      const ends = [end, end = bent(course, from + 1, 0)]
      const middle = ends[0].map((value, k) => (value + ends[1][k]) / 2) as Vec3
      const width = Math.max(course.widths[from], course.widths[from + 1])
      // Between its ends it swings no farther than the bends' full size, each way.
      const reach = apart(ends[0], ends[1]) / 2 + 2 * (SWING + WIDE_SWING) * bendOf(width, width) + width / 2 + VALLEY
      settle({ course: index, from, middle, reach, valley: VALLEY, width, low: course.levels[from + 1], high: course.levels[from] })
    }
  })
  for (let at = 0; at < lakes.length; at += 4) {
    const [lat, lon, tens, halves] = lakes.subarray(at, at + 4)
    const size = tens * 10
    // Its shore goes by where it is, so that it stays as it is when other lakes come or go.
    const place = (lat << 16) ^ (lon & 0xffff)
    const waves: number[] = []
    let wander = 0
    for (const [length, height] of SHORE_WAVES) {
      for (let side = 0; side < 3; side++) {
        const [turn, rise, start] = [0, 1, 2].map((n) => chance(seed + 100 + waves.length + n, place))
        const flat = Math.sqrt(1 - (2 * rise - 1) ** 2)
        const swift = 2 * Math.PI / (length * size)
        waves.push(...[Math.cos(2 * Math.PI * turn) * flat, Math.sin(2 * Math.PI * turn) * flat, 2 * rise - 1].map((way) => way * swift), 2 * Math.PI * start, height * Math.min(size, WANDERING))
        wander += height * Math.min(size, WANDERING)
      }
    }
    const valley = Math.max(LEAST_HOLLOW, Math.min(VALLEY, HOLLOW * size))
    const middle = directionOf(lat, lon).map((value) => value * radius) as Vec3
    settle({ middle, reach: size + wander + valley, valley, width: 2 * size, low: halves / 2, high: halves / 2, waves: Float64Array.from(waves) })
  }

  let level = [...cells.values()].map(({ id, waters }) => {
    const own: Reaching = { lowest: Infinity, highest: -Infinity, widths: [] }
    for (const water of waters) include(own, water)
    bounds.set(cellKey(id), own)
    return id
  })
  while (level.length) level = level.flatMap((id) => {
    const above = tileParent(id)
    if (!above) return []
    const own = bounds.get(cellKey(id))!
    const all = bounds.get(cellKey(above))
    if (!all) {
      // Not spread, which would fill the sizes that are missing with undefined.
      bounds.set(cellKey(above), { ...own, widths: own.widths.slice() })
      return [above]
    }
    all.lowest = Math.min(all.lowest, own.lowest)
    all.highest = Math.max(all.highest, own.highest)
    for (let i = 0; i < Math.max(all.widths.length, own.widths.length); i++) all.widths[i] = Math.max(all.widths[i] ?? 0, own.widths[i] ?? 0)
    return []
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

  /** The nearest place of a stretch or lake: metres to the water's edge, the width and level there, and how deep it is, 0 on land. */
  const near = { aside: 0, width: 0, level: 0, depth: 0 }
  function nearestOf(water: Stretch | Lake, x: number, y: number, z: number): typeof near {
    if ('course' in water) return nearest(lineOf(water), x, y, z)
    const { middle, waves, width, low } = water
    const [px, py, pz] = [x - middle[0], y - middle[1], z - middle[2]]
    let edge = width / 2
    for (let i = 0; i < waves.length; i += 5) edge += waves[i + 4] * Math.sin(waves[i] * px + waves[i + 1] * py + waves[i + 2] * pz + waves[i + 3])
    near.aside = Math.sqrt(px * px + py * py + pz * pz) - edge
    near.width = width
    near.level = low
    near.depth = Math.min(40, Math.max(0, -near.aside * 0.06))
    return near
  }
  function nearest(line: Float64Array, x: number, y: number, z: number): typeof near {
    let best = Infinity
    let piece = 0
    // Between two bends the level goes from the one's to the other's, or the ground would have a cliff there.
    const spacing = (line[5] - line[0]) ** 2 + (line[6] - line[1]) ** 2 + (line[7] - line[2]) ** 2
    let [sum, level] = [0, 0]
    for (let i = 0; i < line.length; i += 5) {
      const distance = (line[i] - x) ** 2 + (line[i + 1] - y) ** 2 + (line[i + 2] - z) ** 2
      if (distance < best) [best, piece] = [distance, i]
      const far = distance + spacing
      const weight = 1 / (far * far * far)
      sum += weight
      level += weight * line[i + 4]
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
    const half = line[at + 3] + share * (line[at + 8] - line[at + 3])
    near.width = 2 * half
    near.level = level / sum
    near.aside = Math.sqrt(closest) - half
    near.depth = near.aside < 0 ? depthOf(near.width) * (1 - (1 + near.aside / half) ** 2) : 0
    return near
  }

  return {
    carve(direction, smallestFeature, land, coast) {
      const waters = cells.get(cellKey(tileAt(bodyId, direction, CELL_LOD)))?.waters
      if (!waters) return null
      const scale = radius / Math.hypot(...direction)
      const [x, y, z] = [direction[0] * scale, direction[1] * scale, direction[2] * scale]
      let [aside, depth, share] = [Infinity, 0, 0]
      let [sum, rivers, level, riverLevel] = [0, 0, 0, 0]
      for (const one of waters) {
        const { middle, reach, valley, width } = one
        // First, as the line of a river once bent is kept.
        if (!drawnRiver(width, smallestFeature)) continue
        if ((middle[0] - x) ** 2 + (middle[1] - y) ** 2 + (middle[2] - z) ** 2 > reach ** 2) continue
        const found = nearestOf(one, x, y, z)
        if (found.aside >= valley || !drawnRiver(found.width, smallestFeature)) continue
        // Between two the level goes from the one's to the other's.
        const weight = (1 - found.aside / valley) ** 2 / (Math.max(0, found.aside) + 5) ** 3
        sum += weight
        level += weight * found.level
        if ('course' in one) {
          rivers += weight
          riverLevel += weight * found.level
        }
        share = Math.max(share, 1 - smooth((found.aside - 100) / (valley - 100)))
        if (found.aside < aside) [aside, depth] = [found.aside, found.depth]
      }
      if (!sum) return null
      // Only rivers come down to the sea.
      const atSea = rivers ? 1 - smooth(coast() / DELTA) : 0
      const water = (level - riverLevel * atSea) / sum
      const profile = water + (aside < 0 ? -depth : bank(aside))
      // It digs anywhere, but raises no banks out of the sea.
      return { bed: land + (profile - land) * share * (profile < land ? 1 : 1 - atSea * rivers / sum), water, aside }
    },
    reaching(id) {
      if (id.lod <= CELL_LOD) return bounds.get(cellKey(id)) ?? null
      const up = id.lod - CELL_LOD
      const waters = cells.get(cellKey({ ...id, lod: CELL_LOD, x: id.x >> up, y: id.y >> up }))?.waters
      if (!waters) return null
      const [x, y, z] = unit(tilePoint(id, TILE_SEGMENTS / 2, TILE_SEGMENTS / 2)).map((value) => value * radius)
      const around = 0.75 * tileEdgeMeters(radius, id.lod)
      const found: Reaching = { lowest: Infinity, highest: -Infinity, widths: [] }
      for (const water of waters) {
        const { middle, reach, valley } = water
        if (Math.hypot(middle[0] - x, middle[1] - y, middle[2] - z) > reach + around) continue
        // A lake's edge may wander twice as fast as one goes.
        if ('course' in water && nearestOf(water, x, y, z).aside > valley + around) continue
        include(found, water)
      }
      return found.widths.length ? found : null
    },
  }
}

function include(all: Reaching, water: Stretch | Lake): void {
  const { width, low, high, valley } = water
  // A river's water may lie as low as the sea near the coast.
  const [lowest, deepest] = 'course' in water ? [low < 50 ? 0 : low, depthOf(width)] : [low, 40]
  all.lowest = Math.min(all.lowest, lowest - deepest)
  all.highest = Math.max(all.highest, high + bank(valley))
  const size = Math.floor(Math.log2(Math.max(1, width)))
  all.widths[size] = Math.max(all.widths[size] ?? 0, width)
}

/** From 32767ths of the way to the north pole and to 180° east. */
function directionOf(lat: number, lon: number): Vec3 {
  const [north, east] = [lat / 32767 * Math.PI / 2, lon / 32767 * Math.PI]
  return [Math.cos(north) * Math.cos(east), Math.sin(north), -Math.cos(north) * Math.sin(east)]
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
