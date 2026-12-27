/**
 * A tiny procedural sky/ground environment for the vehicle's baked parts.
 *
 * A metal PBR surface gets most of its look from specular reflection of its
 * surroundings. This scene has no environment map — only a directional sun and
 * a faint ambient — so the tank and nozzle metals had nothing to reflect and
 * read as black silhouettes at every sun angle but a lucky one.
 *
 * This is deliberately NOT `scene.environment`: the vehicle scene also draws the
 * planet, terrain, atmosphere limb and sun through a multi-pass pipeline, and a
 * scene-wide environment would relight all of it. Instead the texture is
 * assigned as `material.envMap` on the baked parts' materials only
 * (see applyPartEnvMap), so nothing else in the frame changes.
 *
 * Equirectangular, generated in code, no network fetch. three converts it to a
 * PMREM internally when a MeshStandardMaterial references it, so we never touch
 * PMREMGenerator (which would need a renderer handle) ourselves.
 */

import {
  DataTexture,
  EquirectangularReflectionMapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three'
import type { Material, Object3D, Texture } from 'three'

/** Small on purpose: the PMREM blur makes anything larger invisible. */
export const PART_ENV_MAP_WIDTH = 64
export const PART_ENV_MAP_HEIGHT = 32

/**
 * Reflection strength at full sun. Tuned in the mission view: enough to give the
 * tanks form, short of a wash. The vehicle sun light scales this down toward
 * PART_ENV_MAP_SHADOW_FLOOR as the craft enters shadow.
 */
export const PART_ENV_MAP_INTENSITY = 1.2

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

/** The equirectangular reflection texture. Build once and share. */
export function createPartEnvMap(): DataTexture {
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

/**
 * Point every MeshStandardMaterial under `root` at the shared environment.
 * Cloned GLTF scenes share their source materials, so this is idempotent and
 * cheap to re-run per part instance.
 */
export function applyPartEnvMap(root: Object3D, envMap: Texture, intensity: number): void {
  root.traverse((child) => {
    const material = (child as { material?: Material | Material[] }).material
    if (!material) return
    for (const m of Array.isArray(material) ? material : [material]) {
      if (!isStandardMaterial(m)) continue
      litMaterials.add(m)
      // Only when the map itself changes: assigning envMap alters the shader, so
      // it needs a recompile. The intensity below is just a uniform.
      if (m.envMap === envMap) continue
      m.envMap = envMap
      m.envMapIntensity = intensity
      m.needsUpdate = true
    }
  })
}

/**
 * Every material pointed at the shared environment, so the sun light can dim
 * their reflection when the craft crosses into shadow. Cloned GLTF scenes share
 * their source materials, so this holds one entry per baked material — a
 * handful — not one per part instance.
 */
const litMaterials = new Set<EnvMapMaterial>()

/**
 * Set how brightly the baked parts reflect the environment. Called per frame by
 * the vehicle sun light, which owns the sunlit fraction.
 *
 * Deliberately does NOT set `needsUpdate`: `envMapIntensity` is a uniform, so
 * writing it never requires a shader recompile. Flagging an update here would
 * rebuild every part's program every frame.
 */
export function setPartEnvMapIntensity(intensity: number): void {
  for (const m of litMaterials) m.envMapIntensity = intensity
}

interface EnvMapMaterial extends Material {
  envMap: Texture | null
  envMapIntensity: number
}

function isStandardMaterial(material: Material): material is EnvMapMaterial {
  return 'envMapIntensity' in material
}
