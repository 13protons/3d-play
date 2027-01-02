import { create } from 'zustand'
import type { Encounter } from '../sim/orbital/encounter'
import { useTrajectoriesStore, type VehicleMeta } from './trajectories'

interface FlybyState {
  /** Next pass by a moon if the player's craft just coasts. Refreshed by the HUD once a second. */
  coasting: Encounter | null
  /** The same if the maneuver node is flown. */
  planned: Encounter | null
}

/** Whether the flyby path stands in for a craft's one-body orbit, which would be wrong past the encounter. */
export function flybyReplacesOrbit({ id, parentId }: VehicleMeta): boolean {
  return id === useTrajectoriesStore.getState().playerVehicleId && useFlybyStore.getState().coasting?.flyby?.parentId === parentId
}

export const useFlybyStore = create<FlybyState>(() => ({ coasting: null, planned: null }))
