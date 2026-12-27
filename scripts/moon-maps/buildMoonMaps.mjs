// Turn NASA's Moon elevation map into the layered cube-face chunks that MapLayers reads.
//
// Source: ldem_16_uint.tif from the CGI Moon Kit (https://svs.gsfc.nasa.gov/4720), 16 pixels
// per degree, longitude 0 in the centre. It is not committed; see the body's README.
//
// Re-run with `npm run build:moon -- <ldem_16_uint.tif> <output folder>`.

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { CUBE_FACES, faceToDirection } from '../../src/sim/terrain/cube.ts'
import { encodeChunk, MapLayers } from '../../src/sim/terrain/mapLayers.ts'

const WIDTH = 5760
const HEIGHT = 2880
const PER_DEGREE = WIDTH / 360
const RADIUS = 1_737_000
const CHUNK = 256 // cells along a chunk's side; also the base layer's samples per face
const LAYERS = [256, 512, 1024]
const DEGREES = 180 / Math.PI

const [input, output] = process.argv.slice(2)
if (!input || !output) fail('usage: buildMoonMaps.mjs <ldem_16_uint.tif> <output folder>')

function fail(message) {
  console.error(message)
  process.exit(1)
}

/** The pixels of an uncompressed, single-channel, 16-bit, little-endian TIFF of the expected size. */
function readTiff(path) {
  const file = readFileSync(path)
  if (file.length < 8 || file.toString('latin1', 0, 2) !== 'II' || file.readUInt16LE(2) !== 42) {
    fail(`${path} is not a little-endian TIFF`)
  }
  const directory = file.readUInt32LE(4)
  const tags = new Map()
  for (let i = 0; i < file.readUInt16LE(directory); i++) {
    const at = directory + 2 + i * 12
    const size = { 3: 2, 4: 4 }[file.readUInt16LE(at + 2)]
    if (!size) continue
    const count = file.readUInt32LE(at + 4)
    if (count > HEIGHT) continue
    const start = count * size <= 4 ? at + 8 : file.readUInt32LE(at + 8)
    tags.set(file.readUInt16LE(at), Array.from({ length: count }, (_, n) => file.readUIntLE(start + n * size, size)))
  }
  const expect = (tag, name, value) => {
    const found = tags.get(tag)?.[0]
    if (found !== value) fail(`${path}: ${name} is ${found}, expected ${value}`)
  }
  expect(256, 'width', WIDTH)
  expect(257, 'height', HEIGHT)
  expect(258, 'bits per sample', 16)
  expect(259, 'compression', 1)
  expect(277, 'samples per pixel', 1)
  const offsets = tags.get(273) ?? []
  const lengths = tags.get(279) ?? []
  const data = Buffer.concat(offsets.map((offset, n) => file.subarray(offset, offset + lengths[n])))
  if (data.length !== WIDTH * HEIGHT * 2) fail(`${path}: holds ${data.length} bytes of pixels`)
  return new Uint16Array(data.buffer, data.byteOffset, WIDTH * HEIGHT)
}

const pixels = readTiff(input)

/**
 * Mean height in metres over a square `side` degrees across, centred on the direction. It looks
 * at nothing but the direction, so faces that share a point get the same value.
 */
function average([x, y, z], side) {
  const latitude = Math.asin(Math.max(-1, Math.min(1, y))) * DEGREES
  const longitude = Math.atan2(-z, x) * DEGREES
  const halfWidth = Math.min(180, side / 2 / Math.cos(latitude / DEGREES))
  const left = (longitude - halfWidth + 180) * PER_DEGREE
  const right = (longitude + halfWidth + 180) * PER_DEGREE
  const top = Math.max(0, (90 - latitude - side / 2) * PER_DEGREE)
  const bottom = Math.min(HEIGHT, (90 - latitude + side / 2) * PER_DEGREE)
  let sum = 0
  let weight = 0
  for (let row = Math.floor(top); row < bottom; row++) {
    // Pixels shrink toward the poles.
    const tall = (Math.min(bottom, row + 1) - Math.max(top, row)) * Math.cos((90 - (row + 0.5) / PER_DEGREE) / DEGREES)
    for (let column = Math.floor(left); column < right; column++) {
      const part = tall * (Math.min(right, column + 1) - Math.max(left, column))
      sum += part * pixels[row * WIDTH + ((column + WIDTH) % WIDTH)]
      weight += part
    }
  }
  return sum / weight / 2 - 10000 + 400
}

const chunks = new Map() // path inside the output folder -> compressed bytes
const index = { version: '', radius: RADIUS, lowest: 0, highest: 0, layers: [] }
const hash = createHash('sha256').update(String(RADIUS))

/** The layers built so far, read back exactly as the game reads them. */
async function openBuilt() {
  const load = async (path) => path === '/index.json'
    ? new TextEncoder().encode(JSON.stringify(index)).buffer
    : chunks.get(path.slice(1))
  const maps = await MapLayers.open('', load)
  await Promise.all(CUBE_FACES.map((face) => maps.prepare({ bodyId: 'moon', face, lod: 0, x: 0, y: 0 }, 0)))
  return maps
}

for (const samplesPerFace of LAYERS) {
  const below = index.layers.length ? await openBuilt() : null
  const side = CHUNK + 3
  const at = (i) => (i / samplesPerFace) * 2 - 1
  // One value per direction on the cube's edges, to prove that faces agree there.
  const edges = new Map()
  for (const face of CUBE_FACES) {
    for (let cy = 0; cy < samplesPerFace / CHUNK; cy++) {
      for (let cx = 0; cx < samplesPerFace / CHUNK; cx++) {
        const samples = new Int16Array(side * side)
        for (let row = 0; row < side; row++) {
          for (let column = 0; column < side; column++) {
            const i = cx * CHUNK + column - 1
            const j = cy * CHUNK + row - 1
            const direction = faceToDirection(face, at(i), at(j))
            const value = Math.round(average(direction, 90 / samplesPerFace) - (below?.height(direction, 0) ?? 0))
            samples[row * side + column] = value
            const inside = i >= 0 && i <= samplesPerFace && j >= 0 && j <= samplesPerFace
            if (inside && (i === 0 || i === samplesPerFace || j === 0 || j === samplesPerFace)) {
              const key = direction.join()
              if (edges.has(key) && edges.get(key) !== value) fail(`Faces disagree at ${key}`)
              edges.set(key, value)
            }
          }
        }
        const encoded = encodeChunk(samples)
        hash.update(encoded)
        chunks.set(`${samplesPerFace}/${face}-${cx}-${cy}.bin`, new Uint8Array(deflateSync(encoded, { level: 9 })).buffer)
      }
    }
  }
  // Fewer distinct directions than this means faces got different ones for the same point.
  if (edges.size !== 12 * samplesPerFace - 4) fail(`${edges.size} edge points at ${samplesPerFace}`)
  index.layers.push({ samplesPerFace, chunks: 'all' })
  console.log(`built layer ${samplesPerFace}: ${edges.size} shared edge and corner points agree`)
}

const maps = await openBuilt()

// Bounds of the whole body at every detail, overshoot between samples included.
let lowest = Infinity
let highest = -Infinity
for (const face of CUBE_FACES) {
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const { min, max } = maps.range({ bodyId: 'moon', face, lod: 4, x, y }, Infinity)
      lowest = Math.min(lowest, min)
      highest = Math.max(highest, max)
    }
  }
}
index.lowest = Math.floor(lowest)
index.highest = Math.ceil(highest)
index.version = hash.digest('hex').slice(0, 12)

/** North and east positive, in degrees. */
const heightAt = (latitude, longitude) => {
  const [lat, lon] = [latitude / DEGREES, longitude / DEGREES]
  return maps.height([Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon)], 0)
}
// Landmarks that a flipped, mirrored or misread map would get wrong.
const landmarks = [
  ['Mare Crisium', 17, 59, (h) => h < -2500, 'below -2500'],
  ['South polar basin', -53, -169, (h) => h < -5500, 'below -5500'],
  ['Far side highland', 5.4, -158.6, (h) => h > 9000, 'above 9000'],
  ['Its mirror', 5.4, 158.6, (h) => h < 5000, 'below 5000'],
]
let failed = false
for (const [name, latitude, longitude, holds, rule] of landmarks) {
  const height = heightAt(latitude, longitude)
  const ok = holds(height)
  failed ||= !ok
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} (${latitude}, ${longitude}): ${height.toFixed(0)} m, must be ${rule}`)
}
if (failed) fail('Landmark check failed; nothing written.')

let bytes = 0
for (const [path, data] of chunks) {
  mkdirSync(dirname(join(output, path)), { recursive: true })
  writeFileSync(join(output, path), Buffer.from(data))
  bytes += data.byteLength
}
writeFileSync(join(output, 'index.json'), JSON.stringify(index) + '\n')

console.log(`lowest ${index.lowest} m, highest ${index.highest} m (bounds), version ${index.version}`)
for (const { samplesPerFace } of index.layers) {
  const sizes = [...chunks].filter(([path]) => path.startsWith(`${samplesPerFace}/`)).map(([, data]) => data.byteLength)
  console.log(`layer ${samplesPerFace}: ${sizes.length} files, ${(sizes.reduce((a, b) => a + b) / 1e6).toFixed(2)} MB`)
}
console.log(`total: ${(bytes / 1e6).toFixed(2)} MB`)
