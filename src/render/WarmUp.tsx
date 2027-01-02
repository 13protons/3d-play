import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { BURST, BURST_SQUARES } from './burst'
import { RENDER_LAYERS } from './renderLayers'
import { warm } from './warm'

/** Seconds between looks for something new, as models load late. */
const LOOK_EVERY = 0.5

/** Gets what is still hidden ready to be drawn while the mission starts, or the game would stand still when it first shows, such as at staging. */
export function WarmUp() {
  const state = useRef({ known: new WeakSet(), wait: 0, back: null as null | (() => void) })
  // Between what sets this frame's visibility and the render pipeline, and then after that.
  useFrame(({ scene }, delta) => {
    state.current.wait -= delta
    if (state.current.wait > 0) return
    state.current.wait = LOOK_EVERY
    state.current.back = warm(scene, state.current.known)
  }, 0.5)
  useFrame(() => {
    state.current.back?.()
    state.current.back = null
  }, 2)
  // No burst exists before the first staging.
  return <mesh geometry={BURST_SQUARES} material={BURST} layers={RENDER_LAYERS.vehicle} visible={false} />
}
