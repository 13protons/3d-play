import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export const VOLUMES = [1, 0.5, 0.25, 0]

interface SoundState {
  /** 0–1. */
  volume: number
  cycleVolume: () => void
  music: boolean
  toggleMusic: () => void
}

export const useSoundStore = create<SoundState>()(
  persist(
    (set) => ({
      volume: 1,
      cycleVolume: () => set(({ volume }) => ({ volume: VOLUMES[(VOLUMES.indexOf(volume) + 1) % VOLUMES.length] })),
      music: true,
      toggleMusic: () => set(({ music }) => ({ music: !music })),
    }),
    { name: 'solar.sound' },
  ),
)
