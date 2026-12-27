import { create } from 'zustand'
import type { Encounter } from '../sim/orbital/encounter'

interface FlybyState {
  /** Next pass by a moon if the craft just coasts. Refreshed by the HUD once a second. */
  coasting: Encounter | null
  /** The same if the maneuver node is flown. */
  planned: Encounter | null
}

/** Whether the flyby path stands in for the craft's one-body orbit, which would be wrong past the encounter. */
export function flybyReplacesOrbit(parentId: string): boolean {
  return useFlybyStore.getState().coasting?.flyby?.parentId === parentId
}

export const useFlybyStore = create<FlybyState>(() => ({ coasting: null, planned: null }))
