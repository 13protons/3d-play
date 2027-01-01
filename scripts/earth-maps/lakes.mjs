// Places lakes for src/sim/terrain/rivers.ts: the world's own, one where a river ends inland, and smaller ones where rain falls on
// fairly level ground.
// node scripts/earth-maps/lakes.mjs <world folder> <pad longitude there> <out.bin>
// Run after rivers.mjs, as lakes keep clear of rivers. The seed is the planet's, so the lakes are always the same.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { rolldown } from 'rolldown'
import { lakeRadius, mappedLakes, readWorld } from './mappedLakes.mjs'

const [world, padLongitude, out] = process.argv.slice(2)
const RADIUS = 6_371_000
const FEATURE = 60
/** Tries, least radius in metres, and metres from the pad within which they are made: many near it, few elsewhere. */
const TRIES = [[250_000, 700, Infinity], [20_000, 600, 1_500_000], [12_000, 400, 700_000], [5000, 300, 300_000], [700, 150, 60_000]]
const LARGEST = 5000
/** Metres around the pad without any. */
const CLEAR = 6000

const folder = mkdtempSync(join(tmpdir(), 'lakes-'))
const load = async (name) => {
  const bundle = await rolldown({ input: `src/sim/terrain/${name}.ts`, platform: 'node' })
  await bundle.write({ file: join(folder, `${name}.mjs`), format: 'esm' })
  return import(pathToFileURL(join(folder, `${name}.mjs`)).href)
}
const { openGround } = await load('ground')
const { tileAt } = await load('cube')
rmSync(folder, { recursive: true })
const manifest = JSON.parse(readFileSync('public/data/bodies/earth/manifest.json', 'utf8'))
const { launchPad, seed } = manifest.terrain
manifest.terrain.lakes = undefined
const ground = await openGround('earth', manifest, async (path) => new Uint8Array(readFileSync(`public${path}`)).buffer)

let state = seed
const random = () => {
  state = (state + 0x6d2b79f5) | 0
  let t = Math.imul(state ^ (state >>> 15), 1 | state)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
}
const unit = (v) => v.map((value) => value / Math.hypot(...v))
const apart = (a, b) => Math.hypot(...a.map((value, k) => value - b[k])) * RADIUS
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const [la, lo] = [launchPad.latitude, launchPad.longitude].map((degrees) => (degrees * Math.PI) / 180)
const pad = [Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo)]
/** The place that the file's numbers stand for. */
const placed = (lat, lon) => {
  const [a, o] = [(lat / 32767) * (Math.PI / 2), (lon / 32767) * Math.PI]
  return { lat, lon, at: [Math.cos(a) * Math.cos(o), Math.sin(a), -Math.cos(a) * Math.sin(o)] }
}
/** As the file will give it. */
const written = ([x, y, z]) => placed(Math.round((Math.asin(y) / (Math.PI / 2)) * 32767), Math.round((Math.atan2(-z, x) / Math.PI) * 32767))

// The world's cells in boxes of two degrees, to find the one nearest to a place.
const { bio12: rain, bio1: warmth, at: cellAt } = readWorld(world, padLongitude, ['bio12', 'bio1'])
const boxes = new Map()
const boxOf = ([x, y, z]) => [x, y, z].map((v) => Math.floor(v * 30))
for (let cell = 0; cell < rain.length; cell++) {
  const at = cellAt(cell)
  const key = boxOf(at).join()
  if (!boxes.has(key)) boxes.set(key, [])
  boxes.get(key).push([cell, at])
}
const cellNear = (at) => {
  const [i, j, k] = boxOf(at)
  let [best, found] = [Infinity, 0]
  for (let n = 0; n < 27; n++) {
    for (const [cell, to] of boxes.get([i + (n % 3) - 1, j + (Math.floor(n / 3) % 3) - 1, k + Math.floor(n / 9) - 1].join()) ?? []) {
      const distance = apart(at, to)
      if (distance < best) [best, found] = [distance, cell]
    }
  }
  return found
}

const ready = new Set()
/** Metres of dry land, or null in water or in a river's valley. */
async function landAt(at) {
  const id = tileAt('earth', at, 12)
  const key = `${id.face}-${id.x}-${id.y}`
  if (!ready.has(key)) { ready.add(key); await ground.prepare(id, FEATURE) }
  const { surface, above } = ground.wet(at, FEATURE)
  return above === surface && above > 4 ? above : null
}

const lakes = mappedLakes(world, padLongitude).map((lake) => ({ ...lake, ...written(unit(lake.at)) }))
// A river that ends above the sea, and in no lake yet, fills one. A lake it ends in is no higher than it.
const courses = new Int16Array(new Uint8Array(readFileSync(`public${manifest.terrain.rivers}`)).buffer)
for (let at = 1; at < courses.length;) {
  const [count, joins] = courses.subarray(at, at += 3)
  const [lat, lon, width, halves] = courses.subarray((at += 4 * count) - 4, at)
  const end = placed(lat, lon)
  if (joins >= 0 || halves <= 0) continue
  const into = lakes.filter((lake) => apart(lake.at, end.at) < lake.radius)
  if (!into.length) lakes.push({ ...end, radius: lakeRadius(width), level: halves / 2 })
  // All circles of one lake have one level.
  const tops = into.map(({ level }) => level).filter((level) => level > halves / 2)
  for (const lake of lakes) if (tops.includes(lake.level)) lake.level = halves / 2
}
const mapped = lakes.length
const spots = new Map()
const spotOf = (at) => at.map((v) => Math.floor((v * RADIUS) / 30_000))
const note = (lake) => {
  const key = spotOf(lake.at).join()
  spots.set(key, [...(spots.get(key) ?? []), lake])
}
lakes.forEach(note)
const why = { dry: 0, wet: 0, steep: 0, near: 0 }
for (const [tries, least, within] of TRIES) {
  const east = unit(cross([0, 1, 0], pad))
  const north = cross(pad, east)
  for (let n = 0; n < tries; n++) {
    let direction
    if (within === Infinity) {
      const [y, turn] = [2 * random() - 1, 2 * Math.PI * random()]
      direction = [Math.sqrt(1 - y * y) * Math.cos(turn), y, Math.sqrt(1 - y * y) * Math.sin(turn)]
    } else {
      const [far, turn] = [(within / RADIUS) * Math.sqrt(random()), 2 * Math.PI * random()]
      direction = unit(pad.map((v, k) => v + far * (Math.cos(turn) * east[k] + Math.sin(turn) * north[k])))
    }
    const [size, luck] = [Math.min(LARGEST, least * random() ** (-1 / 1.4)), random()]
    const place = written(direction)
    const cell = cellNear(place.at)
    // Ice once scoured cold land, and left it full of lakes.
    if (luck > Math.max(0.03, Math.min(1, (rain[cell] - 300) / 1500)) * (warmth[cell] < 4 ? 1 : 0.5)) { why.dry++; continue }
    if (apart(place.at, pad) < CLEAR + 2 * size) { why.near++; continue }
    const [i, j, k] = spotOf(place.at)
    let crowded = false
    for (let m = 0; m < 27 && !crowded; m++) {
      crowded = (spots.get([i + (m % 3) - 1, j + (Math.floor(m / 3) % 3) - 1, k + Math.floor(m / 9) - 1].join()) ?? [])
        .some((other) => apart(other.at, place.at) < 1.5 * (other.radius + size) + 1500)
    }
    if (crowded) { why.near++; continue }
    const side = unit(cross([0, 1, 0], place.at))
    const ahead = cross(place.at, side)
    const heights = []
    for (let m = 0; m < 18; m++) {
      const [far, turn] = [((m < 6 ? 0.5 : 1.25) * size) / RADIUS, (m * Math.PI) / (m < 6 ? 3 : 6)]
      heights.push(await landAt(unit(place.at.map((v, d) => v + far * (Math.cos(turn) * side[d] + Math.sin(turn) * ahead[d])))))
      if (heights.at(-1) === null) break
    }
    if (heights.at(-1) === null) { why.wet++; continue }
    const shore = heights.slice(6).sort((a, b) => a - b)
    if (shore.at(-1) - shore[0] > 10 + 0.05 * size) { why.steep++; continue }
    // Most of the shore rises from the water, and the rest is a low bank.
    const lake = { ...place, radius: size, level: shore[2] }
    lakes.push(lake)
    note(lake)
  }
}
const numbers = lakes.flatMap(({ lat, lon, radius, level }) => [lat, lon, Math.round(radius / 10), Math.round(level * 2)])
if (numbers.some((value) => !(Math.abs(value) <= 32767))) throw new Error('A number does not fit')
writeFileSync(out, new Uint8Array(Int16Array.from(numbers).buffer))
const far = lakes.map((lake) => apart(lake.at, pad) / 1000)
console.log(mapped, 'on the map or at the end of a river,', lakes.length, 'in all,', numbers.length * 2, 'bytes; within 60, 300 and 1000 km:', ...[60, 300, 1000].map((km) => far.filter((d) => d < km).length), why)
