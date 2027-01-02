import { CustomBlending, OneFactor, OneMinusSrcAlphaFactor, ZeroFactor } from 'three'
import type { Node } from 'three/webgpu'
import { luminance, vec4 } from 'three/tsl'

/**
 * For glowing see-through things in the flight view, with `glowing` as their colour. They leave no depth, so the haze
 * would dim them as if they were as far as what is behind them. So they add how bright they are to the picture's alpha,
 * which is 1 everywhere else, and the haze takes their light out again and leaves it alone (see `compositeWgsl`).
 */
export const OVER_HAZE = { transparent: true, depthWrite: false, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneFactor, blendSrcAlpha: OneFactor, blendDstAlpha: OneFactor } as const

/** For smoke, with its colour times its density, and its density. Alpha becomes how much shows of what is behind it. */
export const SMOKY = { ...OVER_HAZE, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneMinusSrcAlphaFactor } as const

export const glowing = (light: Node<'vec3'>) => vec4(light, luminance(light)) as unknown as Node<'vec4'>
