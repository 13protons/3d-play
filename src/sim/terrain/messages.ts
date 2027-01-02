import type { TileId, Vec3 } from './cube'
import type { LaunchPad } from './launchPad'

/** One square of ground as plain data. The same key always means the same bytes. */
export interface TerrainTile {
  key: string
  id: TileId
  /** Metres above the body's reference radius, 35 × 35, row by row, with a one-point border. The ground alone, without what is built on it. */
  heights: Float32Array
  /** How far the ground itself is above the nearest water, whose shore runs where this crosses 0; absent on a body without any. */
  beds?: Float32Array
  /** The launch pad, on the finest tiles it may reach. Craft stand on its concrete, see `standingAt`. */
  pad?: LaunchPad
  /** The parent tile's drawn triangles at the same points. */
  parentHeights: Float32Array
  /** All 0 until materials exist. */
  materials: Uint8Array
  /** True bounds inside the tile, border left out, for its flat triangles and all finer ground. */
  minHeight: number
  maxHeight: number
  /** Estimate of the metres this tile is off the finest ground; the real gap can be about 3 times that. */
  heightError: number
  /** The parent tile's heightError. */
  parentError: number
}

/** A fixed 3D model on a body. The server says where it stands, and has shaped the ground for it; the client draws it. */
export interface PlacedModel {
  model: 'launchPad'
  /** Of its base, in body-fixed metres from the body's centre, which is straight below it. */
  position: Vec3
  /** The body-fixed direction of its north side. */
  north: Vec3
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
  /** The cover may exceed this when it is under 96, as the coarsest tiles are always included. */
  maxTiles: number
  /** True for the view, whose unseen ground stays coarse; false for contact. The server serves those with false first. */
  cullBeyondHorizon: boolean
  /** Served after all others: ground of a craft that the clock does not wait for. */
  last?: boolean
  /** How many times its height the ground is drawn, which shows more of it over the horizon; 1 if absent. */
  stretch?: number
}

export type TerrainRequest =
  | { type: 'describe'; bodyId: string }
  | { type: 'interest'; interest: TerrainInterest }
  /** Ends every revision of the interest below this one, even those that arrive later. */
  | { type: 'cancel'; id: string; revision: number }
  | { type: 'dropped'; keys: string[] }

/** `sequence` rises from reply to reply, so that one overtaken by a newer one can be told. */
export type TerrainReply =
  /** The body's bounds and models, and why some of its ground is late, or null. Sent again whenever a failed file is done with. */
  | { type: 'body'; bodyId: string; sequence: number; version: string; radius: number; lowest: number; highest: number; models: PlacedModel[]; trouble: string | null }
  | { type: 'cover'; id: string; revision: number; sequence: number; tiles: string[]; maxErrorRadians: number }
  | { type: 'tile'; tile: TerrainTile }
  | { type: 'error'; bodyId: string; sequence: number; message: string }

/** A line to one server. Messages may arrive in any order. */
export interface TerrainTransport {
  post(request: TerrainRequest): void
  onReply(handler: (reply: TerrainReply) => void): void
  /** The server is gone, and all it knew with it. */
  onLost(handler: () => void): void
  close(): void
}

/** Wait before trying again, after this many failures in a row: 1, 2, 4, then every 8 seconds. */
export const retryDelay = (failures: number) => Math.min(8000, 500 * 2 ** failures)
