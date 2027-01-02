/**
 * A tiny procedural sky/ground environment for parts shown outside the flight, in the workshop and the sandbox, where
 * metal would otherwise have nothing to reflect and look black. In flight they reflect what is there: surroundings.ts.
 *
 * Equirectangular, generated in code, no network fetch. three blurs it for dull surfaces itself.
 */

import {
  DataTexture,
  EquirectangularReflectionMapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three'
import type { Scene } from 'three'

/** Small on purpose: the PMREM blur makes anything larger invisible. */
export const PART_ENV_MAP_WIDTH = 64
export const PART_ENV_MAP_HEIGHT = 32

/** Enough to give the tanks form, short of a wash. */
const PART_ENV_MAP_INTENSITY = 1.2

type Rgb = readonly [number, number, number]

// Sampled from the mission's own palette (pale blue sky, dark teal-green ground)
// so reflections read as "this world" rather than a studio grey. The hemispheres
// are kept within ~3:1 of each other: the equirect's up axis is world +Y, which
// is not the craft's local up, so a high-contrast split would swing the tanks
// between bright and black as the vehicle rotates.
const NADIR: Rgb = [40, 54, 45]
const GROUND_HORIZON: Rgb = [96, 110, 104]
const SKY_HORIZON: Rgb = [198, 210, 224]
const ZENITH: Rgb = [132, 160, 196]
// Ground fades into sky between these heights. A hard horizon shows up on smooth
// metal as a straight line across the craft.
const GROUND_EDGE = 0.3
const SKY_EDGE = 0.7

/**
 * RGBA bytes for the equirectangular gradient, row 0 = nadir (v=0, straight
 * down) through a soft horizon around v=0.5 to the last row = zenith. Pure function so
 * it can be unit-tested without a GPU.
 */
export function partEnvMapPixels(
  width: number = PART_ENV_MAP_WIDTH,
  height: number = PART_ENV_MAP_HEIGHT,
): Uint8Array {
  const data = new Uint8Array(width * height * 4)
  for (let row = 0; row < height; row++) {
    const v = (row + 0.5) / height
    const [r, g, b] =
      v < GROUND_EDGE ? mix(NADIR, GROUND_HORIZON, v / GROUND_EDGE)
      : v > SKY_EDGE ? mix(SKY_HORIZON, ZENITH, (v - SKY_EDGE) / (1 - SKY_EDGE))
      : mix(GROUND_HORIZON, SKY_HORIZON, (v - GROUND_EDGE) / (SKY_EDGE - GROUND_EDGE))
    for (let column = 0; column < width; column++) {
      const i = (row * width + column) * 4
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
      data[i + 3] = 255
    }
  }
  return data
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ]
}

function createPartEnvMap(): DataTexture {
  const texture = new DataTexture(
    partEnvMapPixels(),
    PART_ENV_MAP_WIDTH,
    PART_ENV_MAP_HEIGHT,
    RGBAFormat,
    UnsignedByteType,
  )
  texture.mapping = EquirectangularReflectionMapping
  texture.colorSpace = SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

const PART_ENV_MAP = createPartEnvMap()

/** For a Canvas that shows parts outside the flight. */
export function addPartEnvMap({ scene }: { scene: Scene }): void {
  scene.environment = PART_ENV_MAP
  scene.environmentIntensity = PART_ENV_MAP_INTENSITY
}
