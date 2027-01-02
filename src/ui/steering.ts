/** Finger travel, in px, that asks for the full rate of turn. */
const FULL = 60
/** Travel a resting finger makes by itself. */
const SLACK = 6

/** Steering that brings the nose toward a finger dragged this far over the navball: up is S, right is D, at most 1. */
export function steeringFor(dx: number, dy: number): { pitch: number; yaw: number } {
  const length = Math.hypot(dx, dy)
  if (length <= SLACK) return { pitch: 0, yaw: 0 }
  const scale = Math.min(1, (length - SLACK) / (FULL - SLACK)) / length
  return { pitch: dy * scale, yaw: dx * scale }
}
