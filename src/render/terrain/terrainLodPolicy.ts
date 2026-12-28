/** The least share of half the screen's height that a body's radius fills when it is drawn as tiles. */
const LEAST_SCREEN_SHARE = 0.04
/** The same for a body without terrain, whose sphere has the broader rim of air. */
const LEAST_SMOOTH_SCREEN_SHARE = 0.12

/** `halfHeight` is the tangent of half the camera's vertical field of view. */
export function showsTerrainTiles(radius: number, distance: number, halfHeight: number, hasTerrain: boolean): boolean {
  return radius >= (hasTerrain ? LEAST_SCREEN_SHARE : LEAST_SMOOTH_SCREEN_SHARE) * distance * halfHeight
}

/**
 * Scale of the far sphere while tiles are drawn over it. Fast flight can outrun the tiles, and then this
 * shows in place of the sky. Lower than any ground, so that it never does otherwise.
 */
export const UNDER_TILES = 0.99
