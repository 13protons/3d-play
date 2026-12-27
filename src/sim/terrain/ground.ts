import { CRATER_REACH, craterHeight } from './craters'
import { tileEdgeMeters } from './cube'
import type { TileId, Vec3 } from './cube'
import { MapLayers } from './mapLayers'
import type { LoadBytes } from './mapLayers'

/** Raise whenever the same maps and seed would give different heights. */
const GENERATOR_VERSION = 1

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
  height(direction: Vec3, smallestFeature: number): number
  /** Most that detail finer than smallestFeature can add or remove. */
  detailBound(smallestFeature: number): number
  /** True bounds inside the tile, all detail included, read at twice its point spacing or finer. */
  range(id: TileId): { min: number; max: number }
}

export async function openGround(bodyId: string, manifest: BodyManifest, load: LoadBytes): Promise<Ground> {
  const { terrain, physics: { radius } } = manifest
  let maps: MapLayers | null = null
  const sizes: number[] = []
  if (terrain) {
    maps = await MapLayers.open(terrain.maps, load).catch((error: unknown) => {
      console.error(`No height maps for ${bodyId}, using craters alone`, error)
      return null
    })
    const { largest, smallest } = terrain.craters
    for (let size = largest; size >= smallest; size /= 2) sizes.push(size)
  }
  const reach = (included: (size: number) => boolean) =>
    sizes.filter(included).reduce((sum, size) => sum + CRATER_REACH * size, 0)
  const craters = reach(() => true)
  const lowest = (maps?.index.lowest ?? 0) - craters
  const highest = (maps?.index.highest ?? 0) + craters
  // A size is drawn once it is at least twice the smallest feature asked for.
  const drawn = (size: number, smallestFeature: number) => size >= 2 * smallestFeature

  return {
    bodyId,
    version: terrain
      ? [maps?.index.version ?? 'nomap', terrain.seed, terrain.craters.largest, terrain.craters.smallest, GENERATOR_VERSION].join('-')
      : 'flat',
    radius,
    lowest,
    highest,
    prepare: async (id, smallestFeature) => maps?.prepare(id, smallestFeature),
    height(direction, smallestFeature) {
      const [x, y, z] = direction
      const scale = radius / (Math.sqrt(x * x + y * y + z * z) || 1)
      const point: Vec3 = [x * scale, y * scale, z * scale]
      let height = maps?.height(direction, smallestFeature) ?? 0
      for (const size of sizes) {
        if (drawn(size, smallestFeature)) height += craterHeight(point, radius, terrain!.seed, size)
      }
      return height
    },
    detailBound(smallestFeature) {
      // Two map reads both lie within the maps' bounds, so they differ by no more than this.
      const layers = maps?.omits(smallestFeature) ? maps.index.highest - maps.index.lowest : 0
      return layers + reach((size) => !drawn(size, smallestFeature))
    },
    range(id) {
      if (!maps) return { min: lowest, max: highest }
      const { min, max } = maps.range(id, tileEdgeMeters(radius, id.lod) / 16)
      return { min: min - craters, max: max + craters }
    },
  }
}
