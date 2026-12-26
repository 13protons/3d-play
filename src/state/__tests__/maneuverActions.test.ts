import { afterEach, expect, it } from 'vitest'
import { stateToElements } from '../../sim/orbital/kepler'
import { useManeuverStore } from '../maneuver'
import { placeManeuverNode } from '../maneuverActions'
import { useOrbitPredictionStore } from '../orbitPrediction'

afterEach(() => useManeuverStore.getState().reset())

it('keeps the dialled-in speed change when the node moves along the orbit', () => {
  const elements = stateToElements([7e6, 0, 0], [0, 0, 7546], 3.986e14)
  useOrbitPredictionStore.getState().setSnapshot('craft', { elements, simTime: 0 })
  placeManeuverNode('craft', { kind: 'anomaly', anomaly: 1 })
  useManeuverStore.getState().updateDeltaV('craft', { prograde: 3120 })
  const before = useManeuverStore.getState().nodes.craft.simTime

  placeManeuverNode('craft', { kind: 'anomaly', anomaly: 2 })

  const node = useManeuverStore.getState().nodes.craft
  expect(node.simTime).not.toBe(before)
  expect(node.deltaV).toEqual({ prograde: 3120, normal: 0, radial: 0 })
})
