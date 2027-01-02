import { useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/** Lines of a 16:9 picture with as many pixels as the flight views may render; null is all that the screen has, up to 2 for each CSS pixel. */
const RESOLUTIONS = [1080, 1440, null]

interface GraphicsState {
  resolution: number | null
  cycleResolution: () => void
}

export const useGraphicsStore = create<GraphicsState>()(
  persist(
    (set) => ({
      resolution: 1080,
      cycleResolution: () =>
        set(({ resolution }) => ({ resolution: RESOLUTIONS[(RESOLUTIONS.indexOf(resolution) + 1) % RESOLUTIONS.length] })),
    }),
    { name: 'solar.graphics' },
  ),
)

/** Pixels to render for each CSS pixel of a view that fills a window of this size. The browser scales the picture up. */
export function renderRatio(
  { innerWidth, innerHeight, devicePixelRatio }: Pick<Window, 'innerWidth' | 'innerHeight' | 'devicePixelRatio'>,
  resolution: number | null,
): number {
  if (resolution === null) return Math.min(devicePixelRatio, 2)
  // Phones have far more pixels than one can see, and weak graphics chips: for them 1.5 is the limit.
  return Math.min(devicePixelRatio, 1.5, resolution * Math.sqrt(16 / 9 / Math.max(1, innerWidth * innerHeight)))
}

/** `renderRatio` of this window at the player's setting. */
export function useRenderRatio(): number {
  const resolution = useGraphicsStore((s) => s.resolution)
  return useSyncExternalStore(onResize, () => renderRatio(window, resolution))
}

function onResize(changed: () => void) {
  window.addEventListener('resize', changed)
  return () => window.removeEventListener('resize', changed)
}
