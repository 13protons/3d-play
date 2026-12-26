import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/** Highest device pixel ratio the flight views render at. */
const RESOLUTION_CAPS = [1, 1.5, 2]

interface GraphicsState {
  resolutionCap: number
  cycleResolution: () => void
}

export const useGraphicsStore = create<GraphicsState>()(
  persist(
    (set) => ({
      resolutionCap: 1.5,
      cycleResolution: () =>
        set(({ resolutionCap }) => ({
          resolutionCap: RESOLUTION_CAPS[(RESOLUTION_CAPS.indexOf(resolutionCap) + 1) % RESOLUTION_CAPS.length],
        })),
    }),
    { name: 'solar.graphics' },
  ),
)
