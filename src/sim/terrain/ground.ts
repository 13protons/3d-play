import { CRATER_DEPTH, CRATER_RIM, CRATER_ROUNDING, craterGrid, craterHeight, craterRange } from './craters'
import type { Grid } from './craters'
import { tileAt } from './cube'
import type { TileId, Vec3 } from './cube'
import { HILL_SIDES, HILL_SLOPE, openHills, SHARES } from './hills'
import type { Hills } from './hills'
import { BLOCK, padFrame, placePad, withPad } from './launchPad'
import type { LaunchPad } from './launchPad'
import { MapLayers } from './mapLayers'
import type { LoadBytes } from './mapLayers'
import type { PlacedModel } from './messages'
import { ROUGHNESS, ROUGHNESS_SLOPE, roughnessOf } from './roughness'
import { drawnRiver, openRivers } from './rivers'
import type { Rivers } from './rivers'
import { FINEST_LEVEL } from './select'
import { pointSpacing, TILE_SEGMENTS, tilePoint } from './tile'

/**
 * Raise whenever the same maps and seed would give different heights. The stored lakes and pictures are made from
 * those heights: rebuild them too, from `lakes.mjs` on, as public/data/bodies/earth/README.md says.
 */
const GENERATOR_VERSION = 6
/** No ground is farther than 1/√2 of the spacing from a tile's nearest point; the rest is room. */
export const SAMPLE_REACH = 0.75
/** Metres a rim is rounded either side, for each of the smallest feature: the spacing of a tile's points. */
const BLUR = 0.5
/** Waits before each new try at the maps: a brief network failure must not change the ground. */
const RETRY_MS = [1000, 2000, 4000]
/** Finest tiles, 100 to 150 m wide, that the levelled ground can reach from the middle one. */
const PAD_REACH = 2.5
/** Sides in metres of the cubes of each size of roughness. */
const ROUGHNESS_SIDES = [960, 480, 240, 120, 60, 30, 15, 7.5]

async function insist<T>(open: () => Promise<T>): Promise<T> {
  for (const wait of RETRY_MS) {
    try {
      return await open()
    } catch {
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  return open()
}

export interface BodyManifest {
  physics: { radius: number }
  terrain?: {
    seed: number
    maps: string
    craters?: { largest: number; smallest: number }
    /** Metres; leaves out larger sizes of roughness, which the maps already hold. */
    largestRoughness?: number
    /** Ground below height 0 is under a flat sea. */
    sea?: boolean
    launchPad?: LaunchPad
    /** Adds hills drawn from the seed where the maps hold no detail. */
    hills?: boolean
    /** File of rough river courses, to be bent and carved into the ground. */
    rivers?: string
    /** File of the places and levels of lakes, which come with the rivers. */
    lakes?: string
  }
}

/** The one description of a body's surface; heights are metres above its reference radius. */
export interface Ground {
  bodyId: string
  version: string
  radius: number
  lowest: number
  highest: number
  models: PlacedModel[]
  prepare(id: TileId, smallestFeature: number): Promise<void>
  /** The files `prepare` would load, for a caller that must not wait on them; load each with `fetch`. */
  missing(id: TileId, smallestFeature: number): string[]
  fetch(path: string): Promise<void>
  height(direction: Vec3, smallestFeature: number): number
  /**
   * On a body with water, the height with it (`surface`), and how far the ground itself is over the nearest
   * water (`above`), negative under it; far from rivers that is its height over the sea at 0.
   */
  wet?(direction: Vec3, smallestFeature: number): { surface: number; above: number }
  /** The launch pad, if the tile may hold some of it. */
  padOn?(id: TileId): LaunchPad | undefined
  /** Most that detail finer than smallestFeature can add or remove. */
  detailBound(smallestFeature: number): number
  /** Most that map layers left out at this detail can change the ground inside the tile. */
  hidden?(id: TileId, smallestFeature: number): number
  /** Largest crater size left out of a height read at this detail; 0 when none is. */
  largestOmitted(smallestFeature: number): number
  /** True bounds inside the tile, all detail included, read at twice its point spacing or finer. */
  range(id: TileId): { min: number; max: number }
}

export async function openGround(bodyId: string, manifest: BodyManifest, load: LoadBytes): Promise<Ground> {
  const { terrain, physics: { radius } } = manifest
  let maps: MapLayers | null = null
  const craters: { size: number; grid: Grid }[] = []
  let hills: Hills | null = null
  let rivers: Rivers | null = null
  const roughness: { size: number; height: (point: Vec3) => number }[] = []
  if (terrain) {
    maps = await insist(() => MapLayers.open(terrain.maps, load)).catch((error: unknown) => {
      console.error(`No height maps for ${bodyId}, going on without`, error)
      return null
    })
    if (terrain.hills && maps) hills = openHills(radius, terrain.seed, maps.index, (direction) => maps!.height(direction, Infinity))
    if (terrain.rivers && maps) {
      rivers = await insist(() => Promise.all([terrain.rivers, terrain.lakes].map(async (path) => path ? new Int16Array(await load(path)) : new Int16Array()))).then(([courses, lakes]) => openRivers(bodyId, radius, terrain.seed, courses, lakes)).catch((error: unknown) => {
        console.error(`No rivers for ${bodyId}`, error)
        return null
      })
    }
    const { largest, smallest } = terrain.craters ?? { largest: 0, smallest: 1 }
    for (let size = largest; size >= smallest; size /= 2) craters.push({ size, grid: craterGrid(radius, size, terrain.seed) })
    for (const size of ROUGHNESS_SIDES.filter((side) => side <= (terrain.largestRoughness ?? Infinity))) roughness.push({ size, height: roughnessOf(craterGrid(radius, size / 1.5, terrain.seed)) })
  }
  // A size is drawn once it is at least twice the smallest feature asked for.
  const drawn = (size: number, smallestFeature: number) => size >= 2 * smallestFeature
  const omitted = (from: { size: number }[], smallestFeature: number) =>
    from.reduce((sum, { size }) => sum + (drawn(size, smallestFeature) ? 0 : size), 0)
  const hillsOmitted = (smallestFeature: number) =>
    hills ? HILL_SIDES.reduce((sum, side, i) => sum + (drawn(side, smallestFeature) ? 0 : SHARES[i] * side), 0) : 0
  /** The most that the sizes left out at this detail dig and raise. */
  const digs = (smallestFeature: number) =>
    CRATER_DEPTH * omitted(craters, smallestFeature) + ROUGHNESS * omitted(roughness, smallestFeature)
  const raises = (smallestFeature: number) =>
    CRATER_RIM * omitted(craters, smallestFeature) + ROUGHNESS * omitted(roughness, smallestFeature)
  const atSea = (height: number) => terrain?.sea ? Math.max(0, height) : height
  const lowest = atSea((maps?.index.lowest ?? 0) - digs(Infinity) - hillsOmitted(Infinity))
  const highest = atSea((maps?.index.highest ?? 0) + raises(Infinity) + hillsOmitted(Infinity))

  /** The point of the reference sphere in a direction, in metres from its centre. */
  const onSphere = ([x, y, z]: Vec3): Vec3 => {
    const scale = radius / (Math.sqrt(x * x + y * y + z * z) || 1)
    return [x * scale, y * scale, z * scale]
  }

  const natural = (direction: Vec3, smallestFeature: number) => {
    const point = onSphere(direction)
    let height = maps?.height(direction, smallestFeature) ?? 0
    if (hills) height += hills.height(direction, point, smallestFeature, height)
    for (const { size, grid } of craters) {
      if (drawn(size, smallestFeature)) height += craterHeight(point, radius, grid, BLUR * smallestFeature)
    }
    for (const { size, height: rough } of roughness) {
      if (drawn(size, smallestFeature)) height += rough(point)
    }
    return height
  }
  const pad = terrain?.launchPad
  const land = pad ? withPad(pad, radius, natural) : natural
  const wet = (direction: Vec3, smallestFeature: number) => {
    const height = land(direction, smallestFeature)
    const river = rivers?.carve(direction, smallestFeature, height, () => maps!.height(direction, smallestFeature))
    if (!river) return { surface: Math.max(0, height), above: height }
    const { bed, water, aside } = river
    // Past the banks the river's water soon counts no more, even where the land falls away below it.
    return { surface: Math.max(0, bed, aside < 0 ? water : 0), above: Math.min(bed, bed - water + Math.max(0, aside - 150) / 2) }
  }
  const padTile = pad && tileAt(bodyId, padFrame(pad).up, FINEST_LEVEL)
  /** The bounds of a tile that may hold some of the pad take all of it in. */
  const mayHoldPad = ({ face, lod, x, y }: TileId) => {
    if (!padTile || padTile.face !== face) return false
    const [column, row] = [padTile.x, padTile.y].map((at) => (at + 0.5) / 2 ** (FINEST_LEVEL - lod))
    const reach = PAD_REACH / 2 ** (FINEST_LEVEL - lod)
    return column > x - reach && column < x + 1 + reach && row > y - reach && row < y + 1 + reach
  }

  return {
    bodyId,
    version: terrain
      ? [maps?.index.version ?? 'nomap', terrain.seed, terrain.craters?.largest, terrain.craters?.smallest, terrain.largestRoughness, terrain.sea, terrain.hills, pad?.latitude, pad?.longitude, pad?.height, rivers && terrain.rivers, rivers && terrain.lakes, GENERATOR_VERSION].join('-')
      : 'flat',
    radius,
    lowest,
    highest,
    models: pad ? [placePad(pad, radius)] : [],
    prepare: async (id, smallestFeature) => maps?.prepare(id, smallestFeature),
    missing: (id, smallestFeature) => maps?.missing(id, smallestFeature) ?? [],
    fetch: async (path) => maps?.fetch(path),
    height: (direction, smallestFeature) => terrain?.sea ? wet(direction, smallestFeature).surface : land(direction, smallestFeature),
    wet: terrain?.sea ? wet : undefined,
    padOn: (id) => mayHoldPad(id) ? pad : undefined,
    detailBound(smallestFeature) {
      // Rims already drawn still sharpen.
      const rims = CRATER_ROUNDING * BLUR * smallestFeature * craters.filter(({ size }) => drawn(size, smallestFeature)).length
      // Two map reads both lie within the maps' bounds, so they differ by no more than this.
      const layers = maps?.omits(smallestFeature) ? maps.index.highest - maps.index.lowest : 0
      return layers + digs(smallestFeature) + rims + hillsOmitted(smallestFeature)
    },
    hidden(id, smallestFeature) {
      let most = maps?.hidden(id, smallestFeature) ?? 0
      // A river left out is wrong by its whole width, or it would end in mid land as seen from the air.
      rivers?.reaching(id)?.widths.forEach((width) => { if (!drawnRiver(width, smallestFeature)) most = Math.max(most, 4 * width) })
      if (!hills) return most
      for (let row = 0; row <= TILE_SEGMENTS; row += 4) {
        for (let column = 0; column <= TILE_SEGMENTS; column += 4) {
          const direction = tilePoint(id, column, row)
          // Twice, as a tile counts only a quarter of what is hidden, and hills come near their most far oftener than maps do.
          most = Math.max(most, 2 * hills.hidden(direction, smallestFeature, maps!.height(direction, smallestFeature)))
        }
      }
      return most
    },
    // Sizes run from the largest down.
    largestOmitted: (smallestFeature) => craters.find(({ size }) => !drawn(size, smallestFeature))?.size ?? 0,
    range(id) {
      const spacing = pointSpacing(radius, id.lod)
      const feature = 2 * spacing
      const reach = SAMPLE_REACH * spacing
      const large = craters.filter(({ size }) => drawn(size, feature))
      const rough = roughness.filter(({ size }) => drawn(size, feature))
      let deepest = Infinity
      let tallest = -Infinity
      // Ruggedness changes little between points, but not nothing.
      const unseen = Math.min(1, spacing / 20_000) + 0.05
      const left = hillsOmitted(feature)
      for (let row = 0; row <= TILE_SEGMENTS; row++) {
        for (let column = 0; column <= TILE_SEGMENTS; column++) {
          const point = onSphere(tilePoint(id, column, row))
          let low = 0
          let high = 0
          for (const { grid } of large) {
            const [least, most] = craterRange(point, radius, grid, reach, BLUR * feature)
            low += least
            high += most
          }
          for (const { size, height } of rough) {
            const middle = height(point)
            low += Math.max(-ROUGHNESS * size, middle - ROUGHNESS_SLOPE * reach)
            high += Math.min(ROUGHNESS * size, middle + ROUGHNESS_SLOPE * reach)
          }
          deepest = Math.min(deepest, low)
          tallest = Math.max(tallest, high)
        }
      }
      if (hills) {
        let [low, high] = [Infinity, -Infinity]
        // Every second point will do, and costs a quarter.
        for (let row = 0; row <= TILE_SEGMENTS; row += 2) {
          for (let column = 0; column <= TILE_SEGMENTS; column += 2) {
            const direction = tilePoint(id, column, row)
            const middle = hills.height(direction, onSphere(direction), feature, maps!.height(direction, feature))
            const around = Math.min(1, hills.rugged(direction) + unseen) * (HILL_SLOPE * 2 * reach + left)
            low = Math.min(low, middle - around)
            high = Math.max(high, middle + around)
          }
        }
        deepest += low
        tallest += high
      }
      const map = maps?.range(id, feature) ?? { min: 0, max: 0 }
      const river = rivers?.reaching(id)
      const min = Math.min(map.min + deepest - digs(feature), river?.lowest ?? Infinity)
      const max = Math.max(map.max + tallest + raises(feature), river?.highest ?? -Infinity)
      if (!pad || !mayHoldPad(id)) return { min: atSea(min), max: atSea(max) }
      return { min: atSea(Math.min(min, pad.height)), max: atSea(Math.max(max, pad.height + BLOCK.top)) }
    },
  }
}
