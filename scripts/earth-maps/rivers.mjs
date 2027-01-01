// Turn the world's river lines into the rough courses that src/sim/terrain/rivers.ts bends and carves.
// node scripts/earth-maps/rivers.mjs <world folder with river_*.f32> <pad longitude there> <out.bin>
// Needs the built maps in public/data/bodies/earth/terrain, as water runs no higher than the ground they give.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CUBE_FACES } from '../../src/sim/terrain/cube.ts'
import { MapLayers } from '../../src/sim/terrain/mapLayers.ts'
import { lakeRadius, mappedLakes } from './mappedLakes.mjs'

const [world, padLongitude, out] = process.argv.slice(2)
const RADIUS = 6_371_000
/** Cubic metres a second; less is left out. */
const LEAST_FLOW = 500
/** Metres between points. */
const STEP = 8000
/** Metres before the sea where the water already lies low, so that no shore has a waterfall. */
const LOWLAND = 60_000

const read = (name) => new Float32Array(new Uint8Array(readFileSync(join(world, `river_${name}.f32`))).buffer)
const [lat, lon, flow, start] = ['lat', 'lon', 'q', 'start'].map(read)
const direction = (i) => {
  const [la, lo] = [lat[i], lon[i] - padLongitude + 180].map((degrees) => (degrees * Math.PI) / 180)
  return [Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo)]
}
const widthOf = (flow) => 5 * Math.sqrt(flow)
const unit = (v) => v.map((value) => value / Math.hypot(...v))
const apart = (a, b) => Math.hypot(...a.map((value, k) => value - b[k])) * RADIUS

// Every place flows to one next place at most.
const places = new Map()
const placeAt = (i) => {
  const key = `${lat[i]},${lon[i]}`
  if (!places.has(key)) places.set(key, { at: direction(i), to: null, flow: 0, from: [] })
  return places.get(key)
}
for (let line = 0; line < start.length; line++) {
  for (let i = start[line]; i + 1 < (start[line + 1] ?? lat.length); i++) {
    if (flow[i] < LEAST_FLOW) continue
    const [a, b] = [placeAt(i), placeAt(i + 1)]
    if (!a.to) b.from.push(a)
    a.to = b
    a.flow = Math.max(a.flow, flow[i])
  }
}
const all = [...places.values()]
for (const place of all) {
  place.from.sort((a, b) => b.flow - a.flow)
  place.flow ||= place.from[0]?.flow ?? 0
}

const maps = await MapLayers.open('/data/bodies/earth/terrain', async (path) => new Uint8Array(readFileSync(`public${path}`)).buffer)
await Promise.all(maps.index.layers.flatMap(({ samplesPerFace, chunks }) => {
  const count = samplesPerFace / maps.index.layers[0].samplesPerFace
  const names = chunks === 'all' ? CUBE_FACES.flatMap((face) => Array.from({ length: count ** 2 }, (_, i) => `${face}-${i % count}-${Math.floor(i / count)}`)) : chunks
  return names.map((name) => maps.fetch(`/data/bodies/earth/terrain/${samplesPerFace}/${name}.bin`))
}))
const lakes = mappedLakes(world, padLongitude)
/** The ground, or a lake's level from a point before its shore on, so that a river comes in at the level of the lake. */
const groundAt = (at) => lakes.find((lake) => apart(lake.at, at) < lake.radius + STEP)?.level ?? maps.height(at, 0)

// A course follows its largest feeder; smaller ones are courses that join it.
const courses = []
for (const mouth of all.filter(({ to, from }) => !to && from.length)) {
  const open = [[mouth, null]]
  while (open.length) {
    const [end, joined] = open.pop()
    const chain = [end]
    for (let at = joined ? joined.first : end.from[0]; at; at = at.from[0]) chain.unshift(at)
    const course = { chain, points: [], joins: joined?.course ?? null, index: courses.length }
    courses.push(course)
    chain.slice(0, -1).forEach((place) => { place.course = course })
    for (const place of joined ? chain.slice(0, -1) : chain) for (const side of place.from.slice(1)) open.push([place, { first: side, course }])
  }
}

/** A smooth curve through the places. */
const curve = (p, t) => unit([0, 1, 2].map((k) => {
  const [a, b, c, d] = p.map((one) => one[k])
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
}))
for (const { chain, points, joins } of courses) {
  for (let i = 0; i + 1 < chain.length; i++) {
    const near = [-1, 0, 1, 2].map((step) => chain[Math.max(0, Math.min(chain.length - 1, i + step))].at)
    const count = Math.max(1, Math.round(apart(near[1], near[2]) / STEP))
    chain[i].point = points.length
    for (let n = 0; n < count; n++) points.push({ at: curve(near, n / count), flow: chain[i].flow, edge: chain[i] })
  }
  points.push({ at: chain.at(-1).at, flow: chain.at(-2).flow, edge: null })
  if (!joins) chain.at(-1).point = points.length - 1
}

// Water only falls. Sources first, each place once all that feeds it is known.
const level = new Map()
const settle = (place) => {
  const stack = [place]
  while (stack.length) {
    const at = stack.at(-1)
    const waiting = at.from.filter((one) => !level.has(one))
    if (waiting.length) { stack.push(...waiting); continue }
    stack.pop()
    let water = Math.min(Math.max(0, groundAt(at.at)), ...at.from.map((one) => one.leaves))
    level.set(at, water)
    if (!at.course) continue
    for (const point of at.course.points.filter(({ edge }) => edge === at)) {
      water = Math.min(water, Math.max(0, groundAt(point.at)))
      point.water = water
    }
    at.leaves = water
  }
}
const ends = all.filter(({ to }) => !to)
ends.forEach(settle)
// All that end in one lake come down to the lowest of them, and lakes.mjs lowers the lake to that.
const lowest = new Map()
const lakesAt = (end) => level.get(end) > 0 ? lakes.filter((lake) => apart(lake.at, end.at) < lake.radius) : []
for (const end of ends) for (const lake of lakesAt(end)) lowest.set(lake.level, Math.min(level.get(end), lowest.get(lake.level) ?? Infinity))
for (const end of ends) level.set(end, Math.min(level.get(end), ...lakesAt(end).map((lake) => lowest.get(lake.level))))
// Mains come before what joins them, so the way left to the sea is known at each junction.
for (const { chain, points, joins } of courses) {
  const end = chain.at(-1)
  points.at(-1).water = joins ? Math.min(level.get(end), joins.points[end.point].water) : level.get(end)
  // One that ends inland gets a lake there, and comes into it at its level.
  if (!joins && level.get(end) > 0) {
    const shore = lakeRadius(widthOf(points.at(-1).flow)) + STEP
    for (const point of points) if (apart(point.at, end.at) < shore) point.water = level.get(end)
  }
  // One that ends in a lake is as high as that, not as the sea.
  points.at(-1).left = joins ? joins.points[end.point].left : groundAt(end.at) > 0 ? Infinity : 0
  for (let i = points.length - 2; i >= 0; i--) {
    // Counted from the shore, not from where the line ends out at sea.
    const atSea = !points[i + 1].left && groundAt(points[i].at) <= 0
    points[i].left = atSea ? 0 : points[i + 1].left + apart(points[i].at, points[i + 1].at)
  }
  for (const point of points) point.water = Math.min(point.water, 0.3e-3 * point.left * (1 + (point.left / LOWLAND) ** 2))
}

// Whole numbers of 16 bits: for each course its number of points, the course and point it joins or -1, then
// latitude and longitude in 32767ths, metres of width, and half metres of water level for each point.
const numbers = [courses.length]
for (const { chain, points, joins } of courses) {
  numbers.push(points.length, joins ? joins.index : -1, joins ? chain.at(-1).point : -1)
  points.forEach(({ at: [x, y, z], flow, water }, i) => numbers.push(
    Math.round((Math.asin(y) / (Math.PI / 2)) * 32767), Math.round((Math.atan2(-z, x) / Math.PI) * 32767),
    // From nothing at its source.
    Math.round(widthOf(flow) * Math.min(1, (i + 0.1) / 3)), Math.round(water * 2)))
}
if (numbers.some((value) => !(Math.abs(value) <= 32767))) throw new Error('A number does not fit')
writeFileSync(out, new Uint8Array(Int16Array.from(numbers).buffer))
console.log(courses.length, 'courses', courses.reduce((sum, { points }) => sum + points.length, 0), 'points', numbers.length * 2, 'bytes')
