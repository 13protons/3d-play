import type { Vec3 } from './vehicle/referenceFrame'

export interface BodyInfluence {
  id: string
  position: Vec3
  /** Sphere-of-influence radius (m). Omitted for the root body, which has no limit. */
  soiRadius?: number
}

/** How far past its own boundary the current body keeps the craft, so the edge doesn't flicker. */
const LEAVE_MARGIN = 1.02

/** The body whose sphere of influence most tightly contains the craft. */
export function dominantBody(position: Vec3, bodies: BodyInfluence[], currentId: string): string {
  let bestId = currentId
  let bestRadius = Infinity
  let found = false
  for (const body of bodies) {
    const radius = body.soiRadius ?? Infinity
    const distance = Math.hypot(
      position[0] - body.position[0],
      position[1] - body.position[1],
      position[2] - body.position[2],
    )
    if (distance > radius * (body.id === currentId ? LEAVE_MARGIN : 1)) continue
    if (found && radius >= bestRadius) continue
    found = true
    bestId = body.id
    bestRadius = radius
  }
  return bestId
}
