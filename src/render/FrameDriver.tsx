import { useEffect } from 'react'
import { advance, useStore } from '@react-three/fiber'
import { isFrameDue } from '../state/frameRate'

/**
 * Draws its canvas at 60 frames a second at most, and not at all while inactive: display: none
 * doesn't stop a canvas. Needs `frameloop='never'`, as R3F's own loops run at the screen's rate.
 */
export function FrameDriver({ active }: { active: boolean }) {
  const store = useStore()
  useEffect(() => {
    if (!active) return
    let last = performance.now()
    let request = requestAnimationFrame(function loop(now) {
      request = requestAnimationFrame(loop)
      const state = store.getState()
      if (!state.internal.active || !isFrameDue(now)) return
      // R3F takes its clock from here, in seconds; it goes on from where it was when last active.
      advance(state.clock.elapsedTime + Math.max(0.001, (now - last) / 1000), true, state)
      last = now
    })
    return () => cancelAnimationFrame(request)
  }, [active, store])
  return null
}
