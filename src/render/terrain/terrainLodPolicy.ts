/** The least share of half the screen's height that a body's radius fills when it is drawn as tiles. */
const LEAST_SCREEN_SHARE = 0.04

/** `halfHeight` is the tangent of half the camera's vertical field of view. */
export function showsTerrainTiles(radius: number, distance: number, halfHeight: number): boolean {
  return radius >= LEAST_SCREEN_SHARE * distance * halfHeight
}

/**
 * Scale of the far sphere while tiles are drawn over it. Fast flight can outrun the tiles, and then this
 * shows in place of the sky. Lower than any ground, so that it never does otherwise.
 */
export const UNDER_TILES = 0.99
