import { mat3FromQuaternion, mat3MulVec, vec3Add } from '../sim/vehicle/mat3'
import type { VehicleControlMeta } from '../state/trajectories'

const G = 9.80665
/** About half a pixel per g on a screen 1080 pixels high. */
const RADIANS_PER_G = 0.0004
/** Rattling on the spot is enough; a wreck must not throw the view about. */
const MOST_G = 6

/** What the crew feels, in g: every push but gravity. Nothing on the ground. */
export function feltG({ surfaceState, heldUp, mass, thrustBody = [0, 0, 0], aeroForceWorld = [0, 0, 0], orientation }: Pick<VehicleControlMeta, 'surfaceState' | 'heldUp' | 'mass' | 'thrustBody' | 'aeroForceWorld' | 'orientation'>): number {
  if (surfaceState !== 'flying' || heldUp || !mass) return 0
  return Math.hypot(...vec3Add(mat3MulVec(mat3FromQuaternion(orientation), thrustBody), aeroForceWorld)) / mass / G
}

/** Radians to turn the camera by, up and aside, at a time in seconds. In proportion to the g. */
export function gShake(g: number, time: number): [number, number] {
  const size = Math.min(g, MOST_G) * RADIANS_PER_G
  // Speeds that share no beat, so that it never looks like a swing.
  return [
    size * (0.6 * Math.sin(time * 71) + 0.4 * Math.sin(time * 113 + 1)),
    size * (0.6 * Math.sin(time * 83 + 2) + 0.4 * Math.sin(time * 127 + 4)),
  ]
}
