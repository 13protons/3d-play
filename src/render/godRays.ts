import { Color, Vector2 } from 'three'
import {
  Fn,
  If,
  float,
  smoothstep,
  step,
  uniform,
  uv,
  vec2,
  vec4,
} from 'three/tsl'
import type { Node, TextureNode } from 'three/webgpu'

/**
 * The sun's glow: a smooth radial falloff around its projected screen position,
 * scaled by how much of a soft disc there is uncovered.
 *
 * No extra scene render: a point of the disc shines when the beauty pass's DEPTH
 * texture says it is sky (nothing was drawn there), so planets, terrain and the
 * craft all choke the glow. The sun's own glow sprite doesn't write depth, so it
 * never occludes itself.
 *
 * Every pixel shares one coverage value. Testing only the part of the disc on a
 * pixel's own side cut the glow along a hard line whenever a limb crossed the sun.
 *
 * The per-frame inputs (sun screen uv, edge-fade intensity, tint, aspect) are
 * uniforms driven by the caller (see RenderPipeline + sunScreenState).
 */

// Depth taps spread over the disc: enough that a limb crossing it dims the glow smoothly.
const COVERAGE_TAPS = 32
// Falloff integration steps. The integrand is smooth, so a few suffice.
const FALLOFF_STEPS = 8
// The falloff averages the disc along the line from a pixel to the sun, between these
// fractions of the distance left, losing energy per unit of the way travelled.
const NEAR_END = 0.034
const FAR_END = 0.954
const ENERGY_LOSS = 1.81
// Radius of the light-emitting sun disc, as a fraction of viewport height —
// a touch larger than the sun sprite's bright core so rays seed from the glow.
const SUN_DISC_RADIUS = 0.04
// Overall ray brightness. Values stay below the bloom threshold (2.0): the
// rays are LDR scene light, not a bloom source, so they cannot re-introduce
// the subpixel bloom flicker the baked-halo sun removed.
const EXPOSURE = 2.4
// Sky test threshold for STANDARD depth: cleared texels sit at 1.0 and drawn
// geometry lands below; the margin covers float32 rounding for bodies out to
// ~1e10 m (beyond that a body's depth rounds to 1.0 and it reads as sky — such
// bodies are sub-pixel and can't meaningfully occlude anyway). On REVERSED-Z
// canvases (the vehicle view) the clear value is 0.0 and any drawn geometry
// writes a strictly positive value, so the test is an exact compare against 0.
const SKY_DEPTH = 0.9999999

/** The uniform handles the caller drives per frame (typed by their `.value`). */
export interface GodRaysControls {
  sunUv: { value: Vector2 }
  intensity: { value: number }
  tint: { value: Color }
  aspect: { value: number }
}

export interface GodRaysOptions {
  /** Set when the canvas uses a reversed-Z depth buffer (the vehicle view). */
  reversedDepth?: boolean
}

export function buildGodRays(
  depthNode: TextureNode,
  { reversedDepth = false }: GodRaysOptions = {},
): { node: Node; controls: GodRaysControls } {
  const sunUv = uniform(new Vector2(0.5, 0.5))
  const intensity = uniform(0)
  const tint = uniform(new Color(1, 0.66, 0.25))
  const aspect = uniform(16 / 9)

  const discAt = (r: Node<'float'>) => smoothstep(float(SUN_DISC_RADIUS), float(SUN_DISC_RADIUS * 0.3), r)

  const node = Fn(() => {
    const glow = float(0).toVar()

    // Uniform branch: views without the sun pay nothing for the effect.
    If(intensity.greaterThan(0.001), () => {
      const visible = float(0).toVar()
      const total = float(0).toVar()
      for (let i = 0; i < COVERAGE_TAPS; i++) {
        // Golden-angle spiral: even coverage of the disc.
        const r = SUN_DISC_RADIUS * Math.sqrt((i + 0.5) / COVERAGE_TAPS)
        const angle = i * 2.39996
        const weight = discAt(float(r))
        const offset = vec2(float(r * Math.cos(angle)).div(aspect), r * Math.sin(angle))
        const depth = depthNode.sample(sunUv.add(offset)).r
        const sky = reversedDepth
          ? step(depth, float(0)) // 1 only where depth is exactly the 0.0 clear
          : step(float(SKY_DEPTH), depth)
        visible.addAssign(weight.mul(sky))
        total.addAssign(weight)
      }

      // Distance to the sun, round in pixel space (aspect-corrected).
      const d = uv().sub(sunUv).mul(vec2(aspect, 1)).length().max(1e-4).toConst()
      const from = d.mul(NEAR_END).toConst()
      const span = d.mul(FAR_END).min(SUN_DISC_RADIUS).sub(from).max(0).toConst()
      for (let i = 0; i < FALLOFF_STEPS; i++) {
        const r = from.add(span.mul((i + 0.5) / FALLOFF_STEPS))
        glow.addAssign(discAt(r).mul(float(FAR_END).sub(r.div(d)).mul(-ENERGY_LOSS).exp()))
      }
      glow.mulAssign(span.div(d.mul((FAR_END - NEAR_END) * FALLOFF_STEPS)).mul(visible.div(total)))
    })

    return vec4(tint.mul(glow.mul(EXPOSURE).mul(intensity)), 0)
  })()

  return { node, controls: { sunUv, intensity, tint, aspect } }
}
