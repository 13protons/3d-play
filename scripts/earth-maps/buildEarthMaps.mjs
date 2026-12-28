// Turn prepare.py's grids into the layered cube-face chunks that MapLayers reads. Test only.
// node buildEarthMaps.mjs <prepare.py's output> <output folder>
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { CUBE_FACES, directionToFace, faceToDirection } from '../../src/sim/terrain/cube.ts'
import { encodeChunk, MapLayers } from '../../src/sim/terrain/mapLayers.ts'

const [input, output] = process.argv.slice(2)
const RADIUS = 6_371_000
const CHUNK = 256
/** Metres from the pad: full detail within the first, none past the second. */
const MID = [78_000, 97_000]
const FINE = [5_000, 6_500]
/** Level ground for the pad itself, and where it ends. */
const APRON = [120, 400]
const SEA_FLOOR = -60
const LAYERS = [[256], [512], ...[1024, 2048, 4096, 8192, 16384, 32768, 65536].map((n) => [n, MID]), [131072, FINE], [262144, FINE]]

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

/** The grid and ever coarser averages of it, the sea floor cut off first. */
function pyramid(name) {
  const { width, height, spacing, left, top } = meta[name]
  const levels = [{ grid: read(name).map((h) => Math.max(SEA_FLOOR, h)), width, height, spacing }]
  while (levels.at(-1).width % 2 === 0 && levels.at(-1).height % 2 === 0) {
    const last = levels.at(-1)
    const [w, h] = [last.width / 2, last.height / 2]
    const grid = new Float32Array(w * h)
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const k = 2 * j * last.width + 2 * i
      grid[j * w + i] = (last.grid[k] + last.grid[k + 1] + last.grid[k + last.width] + last.grid[k + last.width + 1]) / 4
    }
    levels.push({ grid, width: w, height: h, spacing: last.spacing * 2 })
  }
  return (x, y, size) => {
    const level = levels.findLast((one) => one.spacing <= size * 1.01) ?? levels[0]
    return bilinear(level.grid, level.width, level.height, (x - left) / level.spacing - 0.5, (y - top) / level.spacing - 0.5, false)
  }
}
const mid = pyramid('mid')
const fine = pyramid('fine')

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
const padHeight = fine(...onTiles(padDirection), 240)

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
for (const [samplesPerFace, ring] of LAYERS) {
  const below = index.layers.length ? await openBuilt() : null
  const spacing = Math.PI / 2 * RADIUS / samplesPerFace
  const at = (i) => (i / samplesPerFace) * 2 - 1
  const side = CHUNK + 3
  const across = samplesPerFace / CHUNK
  const names = []
  let min = 0, max = 0
  for (const face of CUBE_FACES) {
    let columns = [0, across - 1], rows = [0, across - 1]
    if (ring) {
      const pad = directionToFace(padDirection)
      if (face !== pad.face) continue
      const reach = Math.ceil(ring[1] * 1.5 / (spacing * CHUNK))
      const around = (u) => { const c = Math.floor((u + 1) / 2 * across); return [Math.max(0, c - reach), Math.min(across - 1, c + reach)] }
      columns = around(pad.u); rows = around(pad.v)
    }
    for (let cy = rows[0]; cy <= rows[1]; cy++) for (let cx = columns[0]; cx <= columns[1]; cx++) {
      const samples = new Int16Array(side * side)
      let used = !ring
      for (let row = 0; row < side; row++) for (let column = 0; column < side; column++) {
        const d = faceToDirection(face, at(cx * CHUNK + column - 1), at(cy * CHUNK + row - 1))
        let value
        if (!ring) value = Math.max(SEA_FLOOR, planetHeight(d)) - (below?.height(d, 0) ?? 0)
        else {
          const distance = away(d)
          const share = 1 - smooth(ring[0], ring[1], distance)
          if (share === 0) continue
          const [x, y] = onTiles(d)
          let target = (ring === FINE ? fine : mid)(x, y, spacing)
          target += (padHeight - target) * (1 - smooth(APRON[0], APRON[1], distance))
          value = share * (target - below.height(d, 0))
          if (Number.isNaN(value)) throw new Error(`No tile ${distance} m from the pad`)
          used = true
        }
        const whole = Math.round(value)
        samples[row * side + column] = whole
        min = Math.min(min, whole); max = Math.max(max, whole)
      }
      if (!used) continue
      const encoded = encodeChunk(samples)
      hash.update(encoded)
      names.push(`${face}-${cx}-${cy}`)
      chunks.set(`${samplesPerFace}/${face}-${cx}-${cy}.bin`, new Uint8Array(deflateSync(encoded, { level: 9 })).buffer)
    }
  }
  // Smooth curves run a little past their samples.
  const bounds = { min: Math.floor(min * 1.3) - 1, max: Math.ceil(max * 1.3) + 1 }
  index.layers.push(ring ? { samplesPerFace, chunks: names, bounds } : { samplesPerFace, chunks: 'all' })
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
