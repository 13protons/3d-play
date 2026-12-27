import type { TileId, Vec3 } from './cube'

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

/** Where a client needs ground; positions are body-fixed metres from the body's centre. */
export interface TerrainInterest {
  id: string
  revision: number
  bodyId: string
  eye: Vec3
  /** Where the craft will be, soonest first; may be empty. */
  path: { position: Vec3; secondsAhead: number }[]
  /**
   * A tile's heightError over its distance from the eye, at most. It is served before all but the
   * soonest of the path, so contact must ask loosely, 0.1 or so, to keep its budget for the path.
   */
  maxErrorRadians: number
  /** The finest level is wanted within this many metres of the eye and of the whole path. */
  finestWithin: number
  /** Below the 96 coarsest tiles it is passed, as the cover is always complete. */
  maxTiles: number
  /** True for the view, false for contact. */
  cullBeyondHorizon: boolean
}
