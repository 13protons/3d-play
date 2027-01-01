// Node runs this file directly for the map build script, hence the .ts extension.
import { CUBE_FACES, directionToFace, faceToDirection, tileEdgeMeters } from './cube.ts'
import type { CubeFace, TileId, Vec3 } from './cube.ts'

export interface MapIndex {
  version: string
  /** Metres; turns a layer's sample count into a spacing. */
  radius: number
  lowest: number
  highest: number
  /**
   * Coarsest first. The first holds heights in one chunk per face, the rest differences from
   * the layers below. A layer that does not cover everything must be zero at its border.
   */
  layers: {
    samplesPerFace: number
    chunks: 'all' | string[] // chunk name: `${face}-${cx}-${cy}`
    /** Bounds of the layer's own differences, for tiles too large to read them all. */
    bounds?: { min: number; max: number }
    /** For each chunk, 16 rows of 16 blocks: '1' where the layer changes the ground throughout. */
    real?: Record<string, string>
  }[]
}

export type LoadBytes = (path: string) => Promise<ArrayBuffer>

type Layer = MapIndex['layers'][number]
/** 16 samples in rows of 4, `side` apart, from `start`. */
type Patch = { samples: Int16Array; side: number; start: number }

// Tiles this deep read their range from samples; larger ones take the whole body's, so that a
// tile's range never depends on which chunks happen to be loaded.
const RANGE_LOD = 4
// A tile wider than this many samples of a layer takes the layer's stored bounds instead.
const RANGE_SAMPLES = 64

/** Row differences, zigzagged, all high bytes then all low bytes: what deflate packs best. */
export function encodeChunk(samples: Int16Array): Uint8Array {
  const count = samples.length
  const side = Math.sqrt(count)
  const bytes = new Uint8Array(count * 2)
  for (let i = 0; i < count; i++) {
    const step = ((samples[i] - (i % side ? samples[i - 1] : 0)) << 16) >> 16
    const zigzag = (step << 1) ^ (step >> 15)
    bytes[i] = zigzag >> 8
    bytes[count + i] = zigzag
  }
  return bytes
}

export function decodeChunk(bytes: Uint8Array): Int16Array {
  const count = bytes.length / 2
  const side = Math.sqrt(count)
  const samples = new Int16Array(count)
  for (let i = 0; i < count; i++) {
    const zigzag = (bytes[i] << 8) | bytes[count + i]
    samples[i] = ((zigzag >>> 1) ^ -(zigzag & 1)) + (i % side ? samples[i - 1] : 0)
  }
  return samples
}

/** The cell holding face coordinate u on a grid of `count` cells, and how far into it. */
function locate(count: number, u: number): [number, number] {
  const at = ((u + 1) / 2) * count
  const cell = Math.max(0, Math.min(count - 1, Math.floor(at)))
  return [cell, at - cell]
}

const weights = (t: number) => [
  (((2 - t) * t - 1) * t) / 2,
  ((3 * t - 5) * t * t + 2) / 2,
  (((4 - 3 * t) * t + 1) * t) / 2,
  ((t - 1) * t * t) / 2,
]

const slopes = (t: number) => [
  ((4 - 3 * t) * t - 1) / 2,
  ((9 * t - 10) * t) / 2,
  ((8 - 9 * t) * t + 1) / 2,
  ((3 * t - 2) * t) / 2,
]

/**
 * Sample weights of the four Bezier points of the curve from a to b. The curve stays within
 * their hull, which closes in on it as the piece gets shorter, overshoot and all.
 */
function hull(a: number, b: number): number[][] {
  const third = (b - a) / 3
  const [first, last] = [weights(a), weights(b)]
  const [leaving, arriving] = [slopes(a), slopes(b)]
  return [first, first.map((w, i) => w + third * leaving[i]), last.map((w, i) => w - third * arriving[i]), last]
}

/** The 16 samples around a cell, weighted across and down. */
function blend({ samples, start, side }: Patch, across: number[], down: number[]): number {
  let sum = 0
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) sum += down[j] * across[i] * samples[start + j * side + i]
  }
  return sum
}

export class MapLayers {
  readonly index: MapIndex
  private readonly root: string
  private readonly load: LoadBytes
  private readonly held = new Map<string, Int16Array>()
  private readonly pending = new Map<string, Promise<void>>()
  /** The chunk each layer was last read from, as the points of a tile lie many to a chunk; no samples where it has none. */
  private readonly last = new Map<Layer, { face: CubeFace; cx: number; cy: number; samples: Int16Array | null }>()
  private lastDrawn: { smallestFeature: number; layers: Layer[] } = { smallestFeature: NaN, layers: [] }

  private constructor(root: string, load: LoadBytes, index: MapIndex) {
    this.root = root
    this.load = load
    this.index = index
  }

  static async open(root: string, load: LoadBytes): Promise<MapLayers> {
    const index = JSON.parse(new TextDecoder().decode(await load(`${root}/index.json`))) as MapIndex
    const maps = new MapLayers(root, load, index)
    const base = index.layers[0]
    await Promise.all(CUBE_FACES.map((face) => maps.fetch(maps.path(base, face, 0, 0))))
    return maps
  }

  /** Loads the chunks a tile needs. Resolves at once if they are held. */
  async prepare(id: TileId, smallestFeature: number): Promise<void> {
    await Promise.all(this.missing(id, smallestFeature).map((path) => this.fetch(path)))
  }

  /** The chunks a tile needs that are not held yet. */
  missing(id: TileId, smallestFeature: number): string[] {
    const drawn = this.layersFor(smallestFeature)
    const layers = id.lod < RANGE_LOD ? drawn : this.index.layers.filter((layer) => drawn.includes(layer) || !this.tooWide(layer, id))
    const size = 2 / 2 ** id.lod
    // Tiles also sample a little past their edges, possibly on the next face.
    const margin = size / 16
    const span = size + 2 * margin
    const wanted = new Set<string>()
    for (const layer of layers) {
      const chunks = layer.samplesPerFace / this.cells
      const steps = Math.ceil(span / (0.5 / chunks))
      const step = span / steps
      const chunkAt = (u: number) => locate(chunks, u)[0]
      for (let row = 0; row <= steps; row++) {
        for (let column = 0; column <= steps; column++) {
          const point = faceToDirection(id.face, id.x * size - 1 - margin + column * step, id.y * size - 1 - margin + row * step)
          const { face, u, v } = directionToFace(point)
          // The reach covers the gaps between points, stretched as they are across a face edge.
          for (let cy = chunkAt(v - 2 * step); cy <= chunkAt(v + 2 * step); cy++) {
            for (let cx = chunkAt(u - 2 * step); cx <= chunkAt(u + 2 * step); cx++) {
              const path = this.path(layer, face, cx, cy)
              if (path && !this.held.has(path)) wanted.add(path)
            }
          }
        }
      }
    }
    return [...wanted]
  }

  /** Throws if a needed chunk was not prepared. */
  height(direction: Vec3, smallestFeature: number): number {
    const { face, u, v } = directionToFace(direction)
    let height = 0
    for (const layer of this.layersFor(smallestFeature)) {
      const [column, s] = locate(layer.samplesPerFace, u)
      const [row, t] = locate(layer.samplesPerFace, v)
      const patch = this.patch(layer, face, column, row)
      if (!patch) continue
      height += blend(patch, weights(s), weights(t))
    }
    return height
  }

  /** Whether a height read at this detail leaves any layer out. */
  omits(smallestFeature: number): boolean {
    return this.layersFor(smallestFeature).length < this.index.layers.length
  }

  /** The most the layers left out at this detail can change the ground inside the tile. */
  hidden(id: TileId, smallestFeature: number): number {
    const drawn = this.layersFor(smallestFeature)
    return this.index.layers.reduce((most, layer) => {
      if (!layer.bounds || drawn.includes(layer) || !this.touches(layer, id)) return most
      return Math.max(most, layer.bounds.max, -layer.bounds.min)
    }, 0)
  }

  private tooWide(layer: Layer, id: TileId): boolean {
    return layer.bounds !== undefined && layer.samplesPerFace / 2 ** id.lod > RANGE_SAMPLES
  }

  /** Whether the layer has any chunk inside the tile. */
  private touches(layer: Layer, { face, lod, x, y }: TileId): boolean {
    if (layer.chunks === 'all') return true
    const perTile = layer.samplesPerFace / this.cells / 2 ** lod
    return layer.chunks.some((name) => {
      const [on, cx, cy] = name.split('-')
      const overlaps = (chunk: number, tile: number) => chunk < (tile + 1) * perTile && chunk + 1 > tile * perTile
      return on === face && overlaps(Number(cx), x) && overlaps(Number(cy), y)
    })
  }

  /**
   * Bounds every height the map layers give inside the tile for `smallestFeature` or anything
   * finer. Heights asked more coarsely than that are not bounded.
   */
  range(id: TileId, smallestFeature: number): { min: number; max: number } {
    if (id.lod < RANGE_LOD) return { min: this.index.lowest, max: this.index.highest }
    const size = 2 / 2 ** id.lod
    // A height may stop at this layer or any finer one, so each of those running sums counts.
    const coarsest = this.layersFor(smallestFeature).length - 1
    const sums = [0, 0, 0, 0]
    let sumLow = 0
    let sumHigh = 0
    let min = Infinity
    let max = -Infinity
    for (const [k, layer] of this.index.layers.entries()) {
      if (this.tooWide(layer, id) || !this.touches(layer, id)) {
        if (this.touches(layer, id)) {
          sumLow += Math.min(0, layer.bounds!.min)
          sumHigh += Math.max(0, layer.bounds!.max)
        }
        if (k >= coarsest) {
          min = Math.min(min, sumLow)
          max = Math.max(max, sumHigh)
        }
        continue
      }
      // The cells the tile touches along one axis, with the hull of its part of each.
      const pieces = (from: number) => {
        const start = ((from + 1) / 2) * layer.samplesPerFace
        const end = ((from + size + 1) / 2) * layer.samplesPerFace
        const first = Math.floor(start)
        return Array.from({ length: Math.ceil(end) - first }, (_, n) => {
          const cell = first + n
          return { cell, points: hull(Math.max(0, start - cell), Math.min(1, end - cell)) }
        })
      }
      const columns = pieces(id.x * size - 1)
      let low = Infinity
      let high = -Infinity
      for (const row of pieces(id.y * size - 1)) {
        for (const column of columns) {
          const patch = this.patch(layer, id.face, column.cell, row.cell)
          if (!patch) {
            low = Math.min(low, 0)
            high = Math.max(high, 0)
            continue
          }
          // As `blend`, but the sums down the columns serve all four points across.
          const { samples, start, side } = patch
          for (const down of row.points) {
            for (let i = 0; i < 4; i++) {
              const at = start + i
              sums[i] = down[0] * samples[at] + down[1] * samples[at + side] + down[2] * samples[at + 2 * side] + down[3] * samples[at + 3 * side]
            }
            for (const across of column.points) {
              const value = across[0] * sums[0] + across[1] * sums[1] + across[2] * sums[2] + across[3] * sums[3]
              if (value < low) low = value
              if (value > high) high = value
            }
          }
        }
      }
      sumLow += low
      sumHigh += high
      if (k < coarsest) continue
      min = Math.min(min, sumLow)
      max = Math.max(max, sumHigh)
    }
    // Room for rounding where a height sits exactly on a bound.
    return { min: min - 1e-6, max: max + 1e-6 }
  }

  /** Cells along one chunk's side: the base layer is one chunk per face. */
  private get cells(): number {
    return this.index.layers[0].samplesPerFace
  }

  private layersFor(smallestFeature: number): Layer[] {
    if (smallestFeature !== this.lastDrawn.smallestFeature) {
      const { layers, radius } = this.index
      const face = tileEdgeMeters(radius, 0)
      this.lastDrawn = { smallestFeature, layers: layers.filter((_, k) => k === 0 || smallestFeature < (2 * face) / layers[k - 1].samplesPerFace) }
    }
    return this.lastDrawn.layers
  }

  /** Null where the layer has no chunk, which means zero. */
  private path(layer: Layer, face: CubeFace, cx: number, cy: number): string | null {
    const name = `${face}-${cx}-${cy}`
    if (layer.chunks !== 'all' && !layer.chunks.includes(name)) return null
    return `${this.root}/${layer.samplesPerFace}/${name}.bin`
  }

  /** Null where the layer has no chunk. */
  private patch(layer: Layer, face: CubeFace, column: number, row: number): Patch | null {
    const cx = Math.floor(column / this.cells)
    const cy = Math.floor(row / this.cells)
    let chunk = this.last.get(layer)
    if (!chunk || chunk.cx !== cx || chunk.cy !== cy || chunk.face !== face) {
      const path = this.path(layer, face, cx, cy)
      const samples = path ? this.held.get(path) : null
      if (samples === undefined) throw new Error(`Map chunk not prepared: ${path}`)
      chunk = { face, cx, cy, samples }
      this.last.set(layer, chunk)
    }
    const { samples } = chunk
    if (!samples) return null
    // One border sample on each side, so the cell's first neighbour is at its own index.
    const side = this.cells + 3
    return { samples, side, start: (row - cy * this.cells) * side + column - cx * this.cells }
  }

  fetch(path: string | null): Promise<void> {
    if (!path || this.held.has(path)) return Promise.resolve()
    let loading = this.pending.get(path)
    if (!loading) {
      loading = this.read(path).finally(() => this.pending.delete(path))
      this.pending.set(path, loading)
    }
    return loading
  }

  private async read(path: string): Promise<void> {
    try {
      const stream = new Blob([await this.load(path)]).stream().pipeThrough(new DecompressionStream('deflate'))
      const samples = decodeChunk(new Uint8Array(await new Response(stream).arrayBuffer()))
      if (samples.length !== (this.cells + 3) ** 2) throw new Error('wrong size')
      this.held.set(path, samples)
    } catch (error) {
      // A dev server answers a missing file with a page, which fails to decode without naming it.
      throw new Error(`Could not read map chunk ${path}: ${error}`, { cause: error })
    }
  }
}
