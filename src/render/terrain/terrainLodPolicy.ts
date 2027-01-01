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
 * How many times its height the orbital view draws the ground, or a planet seen whole would look smooth.
 * Always a little, and more as the camera leaves: too much within a few thousand km turns hills into spikes.
 * Small bodies are rougher for their size, and need less, and one without terrain has nothing to stretch.
 */
export function heightStretch(radius: number, distance: number, hasTerrain: boolean): number {
  if (!hasTerrain) return 1
  return Math.max(1, Math.min(radius / 320_000, Math.max(2, (distance - radius) / 500_000)))
}

/** The orbital camera stays this many radii from a body's centre, over its stretched mountains. */
export const SURFACE_CLEARANCE = 1.02

/** How much of the ground's slope comes from the body's `reliefTexture`, by the camera's height: the same everywhere, or tiles would show as squares. */
export function picturedShare(radius: number, distance: number): number {
  return MathUtils.smoothstep(distance - radius, 100_000, 1_200_000)
}
