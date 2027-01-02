import { Quaternion, Vector3 } from 'three'
import type { VehicleControlMeta } from '../state/trajectories'

/** The stage and centre of mass that the view turns about, and how far it still is from there. */
export interface Pivot { stage: number; centerOfMass: [number, number, number]; left: Vector3 }

/** Seconds in which the view goes most of the way to a new centre of mass. */
const EASE = 0.5

/**
 * The craft is drawn about its centre of mass, which jumps when a stage drops. This keeps the view where the craft was
 * then, and brings it to the new centre of mass little by little, leaving alone where the player has panned to. Moves `camera` and `target`; answers what to pass next time.
 */
export function followPivot(
  before: Pivot | null,
  controls: Pick<VehicleControlMeta, 'currentStage' | 'centerOfMass' | 'orientation'> | undefined,
  camera: Vector3,
  target: Vector3,
  seconds: number,
): Pivot | null {
  if (!controls?.centerOfMass) return before
  const { currentStage: stage = 0, centerOfMass, orientation } = controls
  const step = new Vector3()
  const left = before?.left.clone() ?? new Vector3()
  if (before && stage > before.stage) {
    const [x, y, z] = centerOfMass
    const [oldX, oldY, oldZ] = before.centerOfMass
    step.set(oldX - x, oldY - y, oldZ - z).applyQuaternion(new Quaternion(...orientation))
  } else {
    step.copy(left).multiplyScalar(Math.exp(-seconds / EASE) - 1)
  }
  camera.add(step)
  target.add(step)
  return { stage, centerOfMass, left: left.add(step) }
}
