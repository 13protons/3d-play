import { CRATER_DEPTH, CRATER_RIM, craterHeight, craterRange } from './craters'
import type { TileId, Vec3 } from './cube'
import { MapLayers } from './mapLayers'
import type { LoadBytes } from './mapLayers'
import { pointSpacing, TILE_SEGMENTS, tilePoint } from './tile'

/** Raise whenever the same maps and seed would give different heights. */
const GENERATOR_VERSION = 1
/** No ground is farther than 1/√2 of the spacing from a tile's nearest point; the rest is room. */
export const SAMPLE_REACH = 0.75
/** Waits before each new try at the maps: a brief network failure must not change the ground. */
const RETRY_MS = [1000, 2000, 4000]

async function openMaps(root: string, load: LoadBytes): Promise<MapLayers> {
  for (const wait of RETRY_MS) {
    try {
      return await MapLayers.open(root, load)
    } catch {
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  return MapLayers.open(root, load)
}

export interface BodyManifest {
  physics: { radius: number }
  terrain?: { seed: number; maps: string; craters: { largest: number; smallest: number } }
}

/** The one description of a body's surface; heights are metres above its reference radius. */
export interface Ground {
  bodyId: string
  version: string
  radius: number
  lowest: number
  highest: number
  prepare(id: TileId, smallestFeature: number): Promise<void>
  /** The files `prepare` would load, for a caller that must not wait on them; load each with `fetch`. */
  missing(id: TileId, smallestFeature: number): string[]
  fetch(path: string): Promise<void>
  height(direction: Vec3, smallestFeature: number): number
  /** Most that detail finer than smallestFeature can add or remove. */
  detailBound(smallestFeature: number): number
  /** Largest crater size left out of a height read at this detail; 0 when none is. */
  largestOmitted(smallestFeature: number): number
  /** True bounds inside the tile, all detail included, read at twice its point spacing or finer. */
  range(id: TileId): { min: number; max: number }
}

export async function openGround(bodyId: string, manifest: BodyManifest, load: LoadBytes): Promise<Ground> {
  const { terrain, physics: { radius } } = manifest
  let maps: MapLayers | null = null
  const sizes: number[] = []
  if (terrain) {
    maps = await openMaps(terrain.maps, load).catch((error: unknown) => {
      console.error(`No height maps for ${bodyId}, using craters alone`, error)
      return null
    })
    const { largest, smallest } = terrain.craters
    for (let size = largest; size >= smallest; size /= 2) sizes.push(size)
  }
  const total = (included: (size: number) => boolean) => sizes.filter(included).reduce((sum, size) => sum + size, 0)
  const all = total(() => true)
  const lowest = (maps?.index.lowest ?? 0) - CRATER_DEPTH * all
  const highest = (maps?.index.highest ?? 0) + CRATER_RIM * all
  // A size is drawn once it is at least twice the smallest feature asked for.
  const drawn = (size: number, smallestFeature: number) => size >= 2 * smallestFeature

  /** The point of the reference sphere in a direction, in metres from its centre. */
  const onSphere = ([x, y, z]: Vec3): Vec3 => {
    const scale = radius / (Math.sqrt(x * x + y * y + z * z) || 1)
    return [x * scale, y * scale, z * scale]
  }

  return {
    bodyId,
    version: terrain
      ? [maps?.index.version ?? 'nomap', terrain.seed, terrain.craters.largest, terrain.craters.smallest, GENERATOR_VERSION].join('-')
      : 'flat',
    radius,
    lowest,
    highest,
    prepare: async (id, smallestFeature) => maps?.prepare(id, smallestFeature),
    missing: (id, smallestFeature) => maps?.missing(id, smallestFeature) ?? [],
    fetch: async (path) => maps?.fetch(path),
    height(direction, smallestFeature) {
      const point = onSphere(direction)
      let height = maps?.height(direction, smallestFeature) ?? 0
      for (const size of sizes) {
        if (drawn(size, smallestFeature)) height += craterHeight(point, radius, terrain!.seed, size)
      }
      return height
    },
    detailBound(smallestFeature) {
      // Two map reads both lie within the maps' bounds, so they differ by no more than this.
      const layers = maps?.omits(smallestFeature) ? maps.index.highest - maps.index.lowest : 0
      return layers + CRATER_DEPTH * total((size) => !drawn(size, smallestFeature))
    },
    // Sizes run from the largest down.
    largestOmitted: (smallestFeature) => sizes.find((size) => !drawn(size, smallestFeature)) ?? 0,
    range(id) {
      const spacing = pointSpacing(radius, id.lod)
      const large = sizes.filter((size) => drawn(size, 2 * spacing))
      const small = total((size) => !drawn(size, 2 * spacing))
      let deepest = Infinity
      let tallest = -Infinity
      for (let row = 0; row <= TILE_SEGMENTS; row++) {
        for (let column = 0; column <= TILE_SEGMENTS; column++) {
          const point = onSphere(tilePoint(id, column, row))
          let low = 0
          let high = 0
          for (const size of large) {
            const [least, most] = craterRange(point, radius, terrain!.seed, size, SAMPLE_REACH * spacing)
            low += least
            high += most
          }
          deepest = Math.min(deepest, low)
          tallest = Math.max(tallest, high)
        }
      }
      const map = maps?.range(id, 2 * spacing) ?? { min: 0, max: 0 }
      return { min: map.min + deepest - CRATER_DEPTH * small, max: map.max + tallest + CRATER_RIM * small }
    },
  }
}
