import type { TileId } from './cube'

/** One square of ground as plain data. The same key always means the same bytes. */
export interface TerrainTile {
  key: string
  id: TileId
  /** Metres above the body's reference radius, 35 × 35, row by row, with a one-point border. */
  heights: Float32Array
  /** The parent tile's drawn triangles at the same points. */
  parentHeights: Float32Array
  /** All 0 until materials exist. */
  materials: Uint8Array
  /** True bounds inside the tile, border left out, for its flat triangles and all finer ground. */
  minHeight: number
  maxHeight: number
  /** Metres this tile may be off the finest ground. */
  heightError: number
  /** The parent tile's heightError. */
  parentError: number
}
