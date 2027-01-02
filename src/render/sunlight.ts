import { Vector3 } from 'three'
import { evaluateCurve } from '../sim/curves'
import { useTrajectoriesStore } from '../state/trajectories'
import { towardSun } from './sunShadows'

const up = new Vector3()

/** Roughly how much sun clouds around a craft get, 0 to 1, by its height above the horizon. */
export function sunlightOn(vehicleId: string): number {
  const { vehicles, debris, curves, playerVehicleId, getSimTime } = useTrajectoriesStore.getState()
  const [craft, middle] = [curves[vehicleId], curves[vehicles[debris.includes(vehicleId) ? playerVehicleId : vehicleId]?.parentId]]
  if (!craft || !middle) return 0
  const [a, b] = [evaluateCurve(craft, getSimTime()), evaluateCurve(middle, getSimTime())]
  return Math.sqrt(Math.max(0, up.set(a[0] - b[0], a[1] - b[1], a[2] - b[2]).normalize().dot(towardSun)))
}
