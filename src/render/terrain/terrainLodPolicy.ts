import { MathUtils } from 'three'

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

/**
 * How many times its height the orbital view draws the ground, or a planet seen whole would look smooth. It grows
 * as the camera leaves, so that mountains never reach the camera and are true close by. Small bodies are rougher for
 * their size, and need less.
 */
export function heightStretch(radius: number, distance: number): number {
  return Math.max(1, Math.min(radius / 425_000, (distance - radius) / 150_000))
}

/** How much of the ground's slope comes from the body's `reliefTexture`, by the camera's height: the same everywhere, or tiles would show as squares. */
export function picturedShare(radius: number, distance: number): number {
  return MathUtils.smoothstep(distance - radius, 100_000, 1_200_000)
}
