import { create } from 'zustand'
import type { ManeuverDeltaV, ManeuverNode } from '../sim/maneuverNode'

interface ManeuverState {
  /** One pending maneuver node per vessel. */
  nodes: Record<string, ManeuverNode>
  /** m/s already burned per vessel. Kept off the node so a burn doesn't rebuild the overlay every step. */
  delivered: Record<string, number>
  setNode: (node: ManeuverNode) => void
  updateDeltaV: (vesselId: string, deltaV: Partial<ManeuverDeltaV>) => void
  /** Shift the burn along its orbit, keeping its ΔV. */
  moveNode: (vesselId: string, simTime: number) => void
  deliver: (vesselId: string, deltaV: number) => void
  clearNode: (vesselId: string) => void
  reset: () => void
}

export const useManeuverStore = create<ManeuverState>((set) => ({
  nodes: {},
  delivered: {},
  setNode: (node) =>
    set((state) => ({
      nodes: { ...state.nodes, [node.vesselId]: node },
      delivered: { ...state.delivered, [node.vesselId]: 0 },
    })),
  deliver: (vesselId, deltaV) =>
    set((state) => ({
      delivered: { ...state.delivered, [vesselId]: (state.delivered[vesselId] ?? 0) + deltaV },
    })),
  updateDeltaV: (vesselId, deltaV) =>
    set((state) => {
      const existing = state.nodes[vesselId]
      if (!existing) return state
      return {
        nodes: {
          ...state.nodes,
          [vesselId]: { ...existing, deltaV: { ...existing.deltaV, ...deltaV } },
        },
      }
    }),
  moveNode: (vesselId, simTime) =>
    set((state) => {
      const existing = state.nodes[vesselId]
      return existing ? { nodes: { ...state.nodes, [vesselId]: { ...existing, simTime } } } : state
    }),
  clearNode: (vesselId) =>
    set((state) => {
      if (!state.nodes[vesselId]) return state
      const next = { ...state.nodes }
      delete next[vesselId]
      return { nodes: next }
    }),
  reset: () => set({ nodes: {}, delivered: {} }),
}))
