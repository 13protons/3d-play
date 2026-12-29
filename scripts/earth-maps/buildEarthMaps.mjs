// Turn prepare.py's grids into the layered cube-face chunks that MapLayers reads. Test only.
// node buildEarthMaps.mjs <prepare.py's output> <areas.py's tiles folder> <output folder>
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { CUBE_FACES, directionToFace, faceToDirection } from '../../src/sim/terrain/cube.ts'
import { REAL_BLOCKS } from '../../src/sim/terrain/hills.ts'
import { encodeChunk, MapLayers } from '../../src/sim/terrain/mapLayers.ts'

const [input, tiles, output] = process.argv.slice(2)
const RADIUS = 6_371_000
const CHUNK = 256
/** Level ground for the pad itself, and where it ends. */
const APRON = [120, 400]
const SEA_FLOOR = -60
/** Which share from areas.py lets each layer in, by its samples per face: 480 m ground, then 120, 60 and 30 m. */
const LAYERS = [[256], [512], ...[1024, 2048, 4096, 8192, 16384].map((n) => [n, 'rough']), [32768, 0], [65536, 0], [131072, 1], [262144, 2]]

const meta = JSON.parse(readFileSync(join(input, 'meta.json'), 'utf8'))
const read = (name) => {
  const file = readFileSync(join(input, `${name}.f32`))
  return new Float32Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength))
}
const RAD = Math.PI / 180
const smooth = (from, to, x) => { const t = Math.max(0, Math.min(1, (x - from) / (to - from))); return t * t * (3 - 2 * t) }
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

function bilinear(grid, width, height, x, y, wrap) {
  const c = Math.floor(x), r = Math.floor(y)
  const at = (i, j) => grid[Math.max(0, Math.min(height - 1, j)) * width + (wrap ? (i + width) % width : Math.max(0, Math.min(width - 1, i)))]
  const s = x - c, t = y - r
  return (1 - t) * ((1 - s) * at(c, r) + s * at(c + 1, r)) + t * ((1 - s) * at(c, r + 1) + s * at(c + 1, r + 1))
}

const planet = { grid: read('planet'), ...meta.planet }
function planetHeight([x, y, z]) {
  const u = Math.atan2(-z, x) / (2 * Math.PI) + 0.5
  const v = 0.5 - Math.asin(Math.max(-1, Math.min(1, y))) / Math.PI
  return bilinear(planet.grid, planet.width, planet.height, u * planet.width - 0.5, v * planet.height - 0.5, true)
}

/** Square tiles of points, side by side, some missing. */
class Tiles {
  constructor(lod) {
    this.lod = lod
    this.metres = 256 * 30 * 2 ** lod
    this.loaded = new Map()
    this.keys = readdirSync(tiles).filter((f) => f.startsWith(`${lod}_`) && f.endsWith('.share')).map((f) => f.slice(2, -6).split('_').map(Number))
    this.known = new Set(this.keys.map(([x, y]) => `${x}_${y}`))
  }
  floats(name) {
    const file = readFileSync(join(tiles, name))
    return new Float32Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength))
  }
  /** Heights with the sea floor cut off, and ever coarser averages of them; and the shares. */
  tile(x, y) {
    const key = `${x}_${y}`
    if (!this.known.has(key)) return null
    let found = this.loaded.get(key)
    if (found) return found
    const raw = this.floats(`${this.lod}_${key}.f32`)
    const levels = [Float32Array.from({ length: 256 * 256 }, (_, i) => Math.max(SEA_FLOOR, raw[((i >> 8) + 24) * 304 + (i & 255) + 24]))]
    for (let n = 128; n >= 1; n /= 2) {
      const last = levels.at(-1)
      levels.push(Float32Array.from({ length: n * n }, (_, i) => {
        const k = 2 * Math.floor(i / n) * 2 * n + 2 * (i % n)
        return (last[k] + last[k + 1] + last[k + 2 * n] + last[k + 2 * n + 1]) / 4
      }))
    }
    const share = this.floats(`${this.lod}_${key}.share`)
    found = { levels, share, side: this.lod === 4 ? 32 : 64 }
    this.loaded.set(key, found)
    return found
  }
  /** Bilinear over tiles of side x side values; `missing` stands in for tiles that are not there, or null leaves them out. */
  sample(x, y, side, valuesOf, missing) {
    const u = x / this.metres * side - 0.5, v = y / this.metres * side - 0.5
    const c = Math.floor(u), r = Math.floor(v)
    let sum = 0, weight = 0
    for (let j = r; j <= r + 1; j++) for (let i = c; i <= c + 1; i++) {
      const w = (i === c ? 1 - u + c : u - c) * (j === r ? 1 - v + r : v - r)
      const tx = Math.floor(i / side), ty = Math.floor(j / side)
      const tile = this.tile(tx, ty)
      if (!tile && missing === null) continue
      sum += w * (tile ? valuesOf(tile)[(j - ty * side) * side + i - tx * side] : missing)
      weight += w
    }
    return sum / weight
  }
  height(x, y, size) {
    const level = Math.max(0, Math.min(8, Math.floor(Math.log2(size * 1.01 / (30 * 2 ** this.lod)))))
    return this.sample(x, y, 256 >> level, (tile) => tile.levels[level], null)
  }
  /** `which` of the details, counted from the coarsest. */
  share(x, y, which = 0) {
    if (!this.known.has(`${Math.floor(x / this.metres)}_${Math.floor(y / this.metres)}`)) return 0
    const side = this.lod === 4 ? 32 : 64
    const from = which * side * side
    return this.sample(x, y, side, (tile) => tile.plane?.[which] ?? ((tile.plane ??= [])[which] = tile.share.subarray(from, from + side * side)), 0)
  }
}
const rough = new Tiles(4)
const detail = new Tiles(0)

/** Everything known about the ground at a place, averaged over `size` metres. */
function groundAt(d, x, y, size) {
  const [wide, close] = [rough.share(x, y), detail.share(x, y)]
  let height = Math.max(SEA_FLOOR, planetHeight(d))
  if (wide) height += wide * (rough.height(x, y, size) - height)
  if (close) height += close * (detail.height(x, y, size) - height)
  return height
}

const [padLat, padLon] = meta.pad
const padDirection = [-Math.cos(padLat * RAD), Math.sin(padLat * RAD), 0] // longitude 180
const away = (d) => RADIUS * 2 * Math.asin(Math.min(1, Math.hypot(d[0] - padDirection[0], d[1] - padDirection[1], d[2] - padDirection[2]) / 2))
const turn = (padLon - 180) * RAD
/** East and south, in metres, of the direction the tiles were made around. */
function onTiles([x, y, z]) {
  const lon = Math.atan2(-z, x) + turn
  const flat = Math.hypot(x, z)
  const there = [flat * Math.cos(lon), y, flat * Math.sin(lon)]
  const [t, n, e] = [dot(there, meta.towards), dot(there, meta.north), dot(there, meta.east)]
  return [Math.atan2(e, t) / (2 * Math.PI) * meta.circumference, -Math.asin(n) / (2 * Math.PI) * meta.circumference]
}
/** The game direction of a place on the tiles. */
function fromTiles(x, y) {
  const [a, b] = [x / meta.circumference * 2 * Math.PI, -y / meta.circumference * 2 * Math.PI]
  const [t, n, e] = [Math.cos(b) * Math.cos(a), Math.sin(b), Math.cos(b) * Math.sin(a)]
  const there = [0, 1, 2].map((i) => t * meta.towards[i] + n * meta.north[i] + e * meta.east[i])
  const lon = Math.atan2(there[2], there[0]) - turn
  const flat = Math.hypot(there[0], there[2])
  return [flat * Math.cos(lon), there[1], -flat * Math.sin(lon)]
}
const padHeight = detail.height(...onTiles(padDirection), 240)
/** The chunks a layer needs, as face-column-row. */
function chunksOver(samplesPerFace, gate) {
  if (gate === undefined) {
    const all = [...Array(samplesPerFace / CHUNK).keys()]
    return CUBE_FACES.flatMap((face) => all.flatMap((cy) => all.map((cx) => [face, cx, cy])))
  }
  const from = gate === 'rough' ? rough : detail
  const found = new Map()
  for (const [tx, ty] of from.keys) for (let j = 0; j <= 16; j++) for (let i = 0; i <= 16; i++) {
    const [x, y] = [(tx + Math.min(i / 16, 0.999)) * from.metres, (ty + Math.min(j / 16, 0.999)) * from.metres]
    if (!from.share(x, y, gate === 'rough' ? 0 : gate)) continue
    const { face, u, v } = directionToFace(fromTiles(x, y))
    const chunk = [u, v].map((w) => Math.min(samplesPerFace / CHUNK - 1, Math.floor((w + 1) / 2 * samplesPerFace / CHUNK)))
    found.set(`${face}-${chunk[0]}-${chunk[1]}`, [face, ...chunk])
  }
  return [...found.values()]
}

const chunks = new Map()
const index = { version: '', radius: RADIUS, lowest: 0, highest: 0, layers: [] }
const hash = createHash('sha256')
const load = async (path) => path === '/index.json' ? new TextEncoder().encode(JSON.stringify(index)).buffer : chunks.get(path.slice(1))
const openBuilt = async () => {
  const maps = await MapLayers.open('', load)
  for (const path of chunks.keys()) await maps.fetch(`/${path}`)
  return maps
}

let lowest = 0, highest = 0
for (const [samplesPerFace, gate] of LAYERS) {
  const below = index.layers.length ? await openBuilt() : null
  const spacing = Math.PI / 2 * RADIUS / samplesPerFace
  const at = (i) => (i / samplesPerFace) * 2 - 1
  const side = CHUNK + 3
  const names = []
  const real = {}
  let min = 0, max = 0
  for (const [face, cx, cy] of chunksOver(samplesPerFace, gate)) {
    const samples = new Int16Array(side * side)
    const blocks = new Uint8Array(REAL_BLOCKS ** 2).fill(1)
    for (let row = 0; row < side; row++) for (let column = 0; column < side; column++) {
      const d = faceToDirection(face, at(cx * CHUNK + column - 1), at(cy * CHUNK + row - 1))
      let value
      if (gate === undefined) value = Math.max(SEA_FLOOR, planetHeight(d)) - (below?.height(d, 0) ?? 0)
      else {
        const [x, y] = onTiles(d)
        const share = gate === 'rough' ? rough.share(x, y) : detail.share(x, y, gate)
        // A block is real ground only where all of it is.
        if (share < 0.99 && row > 0 && column > 0 && row <= CHUNK && column <= CHUNK) blocks[((row - 1) * REAL_BLOCKS / CHUNK | 0) * REAL_BLOCKS + ((column - 1) * REAL_BLOCKS / CHUNK | 0)] = 0
        if (share === 0) continue
        let target = groundAt(d, x, y, spacing)
        target += (padHeight - target) * (1 - smooth(APRON[0], APRON[1], away(d)))
        value = share * (target - below.height(d, 0))
        if (Number.isNaN(value)) throw new Error(`No ground at ${x}, ${y}`)
      }
      const whole = Math.round(value)
      samples[row * side + column] = whole
      min = Math.min(min, whole); max = Math.max(max, whole)
    }
    if (gate !== undefined && samples.every((one) => one === 0)) continue
    const encoded = encodeChunk(samples)
    hash.update(encoded)
    names.push(`${face}-${cx}-${cy}`)
    real[names.at(-1)] = blocks.join('')
    chunks.set(`${samplesPerFace}/${face}-${cx}-${cy}.bin`, new Uint8Array(deflateSync(encoded, { level: 9 })).buffer)
  }
  // Smooth curves run a little past their samples.
  const bounds = { min: Math.floor(min * 1.3) - 1, max: Math.ceil(max * 1.3) + 1 }
  index.layers.push(gate !== undefined ? { samplesPerFace, chunks: names, bounds, real } : { samplesPerFace, chunks: 'all' })
  lowest += bounds.min; highest += bounds.max
  const bytes = [...chunks].filter(([p]) => p.startsWith(`${samplesPerFace}/`)).reduce((sum, [, c]) => sum + c.byteLength, 0)
  console.log(`${samplesPerFace}: ${spacing.toFixed(0)} m, ${names.length} files, ${(bytes / 1e6).toFixed(2)} MB, changes ${min}..${max}`)
}
index.lowest = lowest; index.highest = highest
index.version = hash.digest('hex').slice(0, 12)
const maps = await openBuilt()
console.log('pad height', maps.height(padDirection, 0), 'wanted', padHeight)
let bytes = 0
for (const [path, data] of chunks) {
  mkdirSync(dirname(join(output, path)), { recursive: true })
  writeFileSync(join(output, path), Buffer.from(data))
  bytes += data.byteLength
}
writeFileSync(join(output, 'index.json'), JSON.stringify(index) + '\n')
console.log(`total ${(bytes / 1e6).toFixed(2)} MB`)
