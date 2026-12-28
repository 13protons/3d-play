import { create } from 'zustand'

export interface Mission {
  title: string
  /** Body the craft has to land on. */
  landOn: string
}

interface MissionState {
  mission: Mission | null
  status: 'active' | 'success' | 'failed'
  start: (mission: Mission | null) => void
  /** Feed the craft's current surface state; only a crash can follow a landing, as the flight goes on. */
  report: (bodyId: string, surfaceState: 'flying' | 'landed' | 'crashed') => void
}

export const useMissionStore = create<MissionState>((set, get) => ({
  mission: null,
  status: 'active',
  start: (mission) => set({ mission, status: 'active' }),
  report: (bodyId, surfaceState) => {
    const { mission, status } = get()
    if (!mission || status === 'failed') return
    if (surfaceState === 'crashed') set({ status: 'failed' })
    if (surfaceState === 'landed' && bodyId === mission.landOn) set({ status: 'success' })
  },
}))
