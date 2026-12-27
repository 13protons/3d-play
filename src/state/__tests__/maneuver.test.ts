import { beforeEach, describe, expect, it } from 'vitest'
import { useManeuverStore } from '../maneuver'
import { stopSim } from '../bridge'
import { stateToElements } from '../../sim/orbital/kepler'

const node = {
  id: 'n', vesselId: 'v', simTime: 100,
  deltaV: { prograde: 50, normal: 0, radial: 0 },
  referenceElements: stateToElements([7e6, 0, 0], [0, 0, 7500], 3.986e14),
  referenceSimTime: 0,
}

describe('maneuver store', () => {
  beforeEach(() => useManeuverStore.getState().reset())

  it('accumulates delivered speed without replacing the node object', () => {
    useManeuverStore.getState().setNode(node)
    useManeuverStore.getState().deliver('v', 20)
    useManeuverStore.getState().deliver('v', 5)
    expect(useManeuverStore.getState().delivered.v).toBe(25)
    expect(useManeuverStore.getState().nodes.v).toBe(node)
  })

  it('starts a new node from zero delivered', () => {
    useManeuverStore.getState().setNode(node)
    useManeuverStore.getState().deliver('v', 20)
    useManeuverStore.getState().setNode({ ...node, simTime: 200 })
    expect(useManeuverStore.getState().delivered.v ?? 0).toBe(0)
  })

  it('nudges the burn time without touching the dialled-in speed change', () => {
    useManeuverStore.getState().setNode(node)
    useManeuverStore.getState().moveNode('v', 110)
    expect(useManeuverStore.getState().nodes.v).toEqual({ ...node, simTime: 110 })
  })

  it('does not leak a node into the next mission', () => {
    useManeuverStore.getState().setNode(node)
    stopSim()
    expect(useManeuverStore.getState().nodes).toEqual({})
  })
})
