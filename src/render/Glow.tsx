import { AdditiveBlending } from 'three'
import { SpriteNodeMaterial } from 'three/webgpu'
import { cameraPosition, float, fract, modelWorldMatrix, time, uniform, uv, vec3, vec4 } from 'three/tsl'
import type { Vec3 } from '../sim/vehicle/mat3'
import { RENDER_LAYERS } from './renderLayers'
import { LAMP_COLOR, padLamps } from './padLamps'

/** Seconds from one flash of the red lights to the next, and about how long it lasts. */
const [FLASH_EVERY, FLASH] = [3, 0.2]
/** At least this wide on screen, by distance, so that a craft can be found at night. */
const LEAST_WIDTH = 0.006

/** A lamp as seen from outside: a bright core in a soft halo, `size` metres wide. It lights nothing. */
function glow(color: readonly [number, number, number], size: number, strength: ReturnType<typeof float>) {
  const material = new SpriteNodeMaterial({ transparent: true, blending: AdditiveBlending })
  const fromMiddle = uv().sub(0.5).length().mul(2)
  const halo = fromMiddle.oneMinus().max(0).pow(3)
  const core = fromMiddle.smoothstep(0.08, 0.2).oneMinus()
  material.colorNode = vec4(vec3(...color).mul(halo.add(core.mul(6))).mul(strength), 1)
  // Where it writes its depth, flames behind the craft would show through, so not where it is black.
  material.maskNode = halo.mul(strength).greaterThan(0.001)
  const distance = modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xyz.sub(cameraPosition).length()
  material.scaleNode = distance.mul(LEAST_WIDTH).max(size)
  return material
}

const sinceFlash = fract(time.div(FLASH_EVERY)).sub(0.5).mul(FLASH_EVERY / FLASH)
const MATERIALS = {
  red: glow([1, 0.05, 0.02], 2, sinceFlash.mul(sinceFlash).negate().exp() as unknown as ReturnType<typeof float>),
  green: glow([0.1, 1, 0.25], 0.35, uniform(1) as unknown as ReturnType<typeof float>),
  flood: glow(LAMP_COLOR, 9, padLamps.on as unknown as ReturnType<typeof float>),
}

export function Glow({ kind, at }: { kind: keyof typeof MATERIALS; at: Vec3 }) {
  // After the flames, as its depth would cut off those behind it.
  return <sprite renderOrder={1} position={at} material={MATERIALS[kind]} layers={RENDER_LAYERS.plume} />
}
