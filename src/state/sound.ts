import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export const VOLUMES = [1, 0.5, 0.25, 0]

interface SoundState {
  /** 0–1. */
  effects: number
  /** 0–1. */
  music: number
  cycle: (of: 'effects' | 'music') => void
}

export const useSoundStore = create<SoundState>()(
  persist(
    (set) => ({
      effects: 1,
      music: 0.5,
      cycle: (of) => set((s) => ({ [of]: VOLUMES[(VOLUMES.indexOf(s[of]) + 1) % VOLUMES.length] })),
    }),
    { name: 'solar.volumes' },
  ),
)
