import { describe, expect, it } from 'vitest'
import { CUBE_FACES, faceToDirection } from '../cube'
import type { TileId, Vec3 } from '../cube'
import { decodeChunk, encodeChunk, MapLayers } from '../mapLayers'
import type { LoadBytes, MapIndex } from '../mapLayers'

const RADIUS = 1000
const CELLS = 8
// Below twice the base spacing (about 196 m here), so the sharper layer is used.
const FINE = 10

/** Deterministic noise, so failures repeat. */
const noise = (n: number) => {
  const value = Math.sin(n * 12.9898) * 43758.5453
  return value - Math.floor(value)
}

async function deflate(bytes: Uint8Array): Promise<ArrayBuffer> {
  const stream = new Blob([bytes.slice()]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Response(stream).arrayBuffer()
}

// Heights depend only on the direction, as the build script's do, so shared edges agree.
const rough = ([x, y, z]: Vec3, scale: number) =>
  Math.round(scale * (Math.sin(7 * x + 1) + Math.sin(9 * y + 2) * Math.sin(5 * z + 3) + Math.sin(11 * z)))

/**
 * A base layer of 8 samples per face and, with `sharper` chunk names, a layer of 16 over them.
 * `oneSigned` lifts that layer wholly above zero and adds a layer of 32 wholly below it.
 */
async function files(sharper: 'all' | string[] | null, oneSigned = false): Promise<Map<string, ArrayBuffer>> {
  const out = new Map<string, ArrayBuffer>()
  const layers: MapIndex['layers'] = [{ samplesPerFace: CELLS, chunks: 'all' }]
  if (sharper) layers.push({ samplesPerFace: 2 * CELLS, chunks: sharper })
  if (oneSigned) layers.push({ samplesPerFace: 4 * CELLS, chunks: 'all' })
  const lean: Record<number, number> = oneSigned ? { [2 * CELLS]: 800, [4 * CELLS]: -400 } : {}
  // The bounds of every run of layers from the base up, as a coarse height stops at any of them.
  let sumLow = 0
  let sumHigh = 0
  let lowest = 0
  let highest = 0
  for (const { samplesPerFace, chunks } of layers) {
    const scale = samplesPerFace === CELLS ? 500 : 100
    let min = Infinity
    let max = -Infinity
    for (const face of CUBE_FACES) {
      for (let cy = 0; cy < samplesPerFace / CELLS; cy++) {
        for (let cx = 0; cx < samplesPerFace / CELLS; cx++) {
          const name = `${face}-${cx}-${cy}`
          if (chunks !== 'all' && !chunks.includes(name)) continue
          const side = CELLS + 3
          const samples = Int16Array.from({ length: side * side }, (_, n) => {
            const column = (n % side) - 1
            const row = Math.floor(n / side) - 1
            // A layer with partial coverage has to reach zero at its border.
            const border = chunks !== 'all' && (column <= 0 || column >= CELLS || row <= 0 || row >= CELLS)
            const at = (i: number) => (i / samplesPerFace) * 2 - 1
            const height = rough(faceToDirection(face, at(cx * CELLS + column), at(cy * CELLS + row)), scale) + (lean[samplesPerFace] ?? 0)
            return border ? 0 : height
          })
          min = Math.min(min, ...samples)
          max = Math.max(max, ...samples)
          out.set(`m/${samplesPerFace}/${name}.bin`, await deflate(encodeChunk(samples)))
        }
      }
    }
    sumLow += min - 0.28125 * (max - min)
    sumHigh += max + 0.28125 * (max - min)
    lowest = Math.min(lowest, sumLow)
    highest = Math.max(highest, sumHigh)
  }
  const index: MapIndex = { version: 'test', radius: RADIUS, lowest, highest, layers }
  out.set('m/index.json', new TextEncoder().encode(JSON.stringify(index)).buffer)
  return out
}

const loader = (map: Map<string, ArrayBuffer>): LoadBytes => async (path) => {
  const bytes = map.get(path)
  if (!bytes) throw new Error(`no ${path}`)
  return bytes
}

const faceTiles = (): TileId[] => CUBE_FACES.map((face) => ({ bodyId: 'moon', face, lod: 0, x: 0, y: 0 }))

async function openAll(sharper: 'all' | string[] | null, oneSigned = false): Promise<MapLayers> {
  const layers = await MapLayers.open('m', loader(await files(sharper, oneSigned)))
  await Promise.all(faceTiles().map((id) => layers.prepare(id, FINE)))
  return layers
}

describe('chunk coding', () => {
  it('restores a chunk exactly', () => {
    const samples = Int16Array.from({ length: 121 }, (_, n) => noise(n) * 65536 - 32768)
    samples.set([-32768, 32767, -32768, 0])
    expect(decodeChunk(encodeChunk(samples))).toEqual(samples)
  })
})

describe('layered maps', () => {
  it('has no step across face edges or at the poles', async () => {
    const layers = await openAll('all')
    const step = (a: Vec3, b: Vec3) => Math.abs(layers.height(a, FINE) - layers.height(b, FINE))
    for (let n = 0; n < 200; n++) {
      const face = CUBE_FACES[n % 6]
      const along = noise(n) * 2 - 1
      const edge = n % 4 < 2 ? 1 : -1
      const at = (across: number) => n % 2 ? faceToDirection(face, across, along) : faceToDirection(face, along, across)
      expect(step(at(edge - 1e-9), at(edge + 1e-9))).toBeLessThan(1e-3)
    }
    for (const pole of [1, -1]) {
      expect(step([1e-9, pole, 0], [-1e-9, pole, 0])).toBeLessThan(1e-3)
      expect(step([0, pole, 1e-9], [0, pole, -1e-9])).toBeLessThan(1e-3)
    }
  })

  it('is unchanged by a sharper layer outside its coverage, and has no step at its border', async () => {
    const base = await openAll(null)
    const layers = await openAll(['px-0-0'])
    // px-0-0 covers u and v in [-1, 0].
    const inside = faceToDirection('px', -0.55, -0.45)
    expect(layers.height(inside, FINE)).not.toBe(base.height(inside, FINE))
    for (let n = 0; n < 200; n++) {
      const outside = faceToDirection(CUBE_FACES[n % 6], noise(n), noise(n + 500) * 2 - 1)
      expect(layers.height(outside, FINE)).toBe(base.height(outside, FINE))
      const along = -noise(n)
      for (const edge of [-1, 0]) for (const [a, b] of [
        [faceToDirection('px', edge - 1e-9, along), faceToDirection('px', edge + 1e-9, along)],
        [faceToDirection('px', along, edge - 1e-9), faceToDirection('px', along, edge + 1e-9)],
      ]) expect(Math.abs(layers.height(a, FINE) - layers.height(b, FINE))).toBeLessThan(1e-3)
    }
  })

  it('never leaves its stated range, however coarse the height asked for', async () => {
    const layers = await openAll('all', true)
    for (let n = 0; n < 50; n++) {
      const lod = n % 9
      const count = 2 ** lod
      const id = { bodyId: 'moon', face: CUBE_FACES[n % 6], lod, x: Math.floor(noise(n) * count), y: Math.floor(noise(n + 99) * count) }
      await layers.prepare(id, FINE)
      for (let k = 0; k < 100; k++) {
        const u = ((id.x + noise(n * 100 + k)) / count) * 2 - 1
        const v = ((id.y + noise(n * 100 + k + 7777)) / count) * 2 - 1
        // The base alone, then two layers, then all three. A range covers its own detail and finer.
        const details = [1000, 300, FINE]
        details.forEach((asked, coarsest) => {
          const { min, max } = layers.range(id, asked)
          for (const smallestFeature of details.slice(coarsest)) {
            const height = layers.height(faceToDirection(id.face, u, v), smallestFeature)
            expect(height).toBeGreaterThanOrEqual(min)
            expect(height).toBeLessThanOrEqual(max)
          }
        })
      }
    }
  })

  it('narrows the range of a small tile', async () => {
    const layers = await openAll('all')
    const width = ({ min, max }: { min: number; max: number }) => max - min
    const id = { bodyId: 'moon', face: 'px', lod: 8, x: 100, y: 100 } as const
    await layers.prepare(id, FINE)
    // The 16 samples around it span most of a face; the surface inside it hardly moves.
    expect(width(layers.range(id, FINE))).toBeLessThan((layers.index.highest - layers.index.lowest) / 20)
  })

  it('leaves coarser surfaces out of a range asked at fine detail', async () => {
    const layers = await openAll('all', true)
    const id = { bodyId: 'moon', face: 'px', lod: 8, x: 100, y: 100 } as const
    await layers.prepare(id, FINE)
    const width = (smallestFeature: number) => {
      const { min, max } = layers.range(id, smallestFeature)
      return max - min
    }
    expect(width(FINE)).toBeLessThan(width(300))
    expect(width(300)).toBeLessThan(width(Infinity))
  })

  it('refuses to answer from a chunk that is not loaded', async () => {
    const layers = await MapLayers.open('m', loader(await files('all')))
    const direction: Vec3 = [1, 0.1, 0.2]
    expect(() => layers.height(direction, FINE)).toThrow()
    // Coarse enough for the base layer alone, which opening loads.
    expect(() => layers.height(direction, 1000)).not.toThrow()
  })

  it('asks again for a chunk whose load failed', async () => {
    const map = await files('all')
    let down = false
    const load = loader(map)
    const layers = await MapLayers.open('m', (path) => down ? Promise.reject(new Error('down')) : load(path))
    down = true
    await expect(layers.prepare(faceTiles()[0], FINE)).rejects.toThrow('down')
    down = false
    await layers.prepare(faceTiles()[0], FINE)
    expect(() => layers.height([1, 0.1, 0.2], FINE)).not.toThrow()
  })
})
