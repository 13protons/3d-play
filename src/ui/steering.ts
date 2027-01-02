/** Finger travel, in px, that asks for the full rate of turn. */
const FULL = 60
/** Travel a resting finger makes by itself. */
const SLACK = 6

/** Steering that turns the navball along with a finger dragged this far over it: up is W, right is A, at most 1. */
export function steeringFor(dx: number, dy: number): { pitch: number; yaw: number } {
  const length = Math.hypot(dx, dy)
  if (length <= SLACK) return { pitch: 0, yaw: 0 }
  const scale = Math.min(1, (length - SLACK) / (FULL - SLACK)) / length
  return { pitch: -dy * scale, yaw: -dx * scale }
}
