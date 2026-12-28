import { Vector3 } from 'three'
import type { OrbitControls } from 'three-stdlib'
import type { Vec3 } from '../sim/terrain/cube'

const LEAST_CAMERA_HEIGHT = 2
/** Each looks up the ground; these leave a camera 10 km out within centimetres of its least height. */
const SWING_ROUNDS = 10

/**
 * Push a point radially out to a sphere's surface if it's inside it; leave it alone
 * otherwise. Used to keep the camera from entering a body — both the orbital camera
 * (against every body) and the landed vehicle camera (against its parent). Unlike a
 * flat tangent-plane clamp, a sphere lets the camera orbit freely down to just above
 * the ground (e.g. to look up at the sky) without dropping below the surface.
 *
 * Mutates `point` in place (callers pass `camera.position`).
 */
export function clampOutsideSphere(
  point: Vector3,
  centerX: number,
  centerY: number,
  centerZ: number,
  minRadius: number,
): void {
  const dx = point.x - centerX
  const dy = point.y - centerY
  const dz = point.z - centerZ
  const distance = Math.hypot(dx, dy, dz)
  if (distance > 0 && distance < minRadius) {
    const scale = minRadius / distance
    point.set(centerX + dx * scale, centerY + dy * scale, centerZ + dz * scale)
  }
}

/**
 * Moves the camera as the controls ask, then, if that took it under the ground, swings it up around its target.
 * `groundRadius` gives the ground's distance from the body's centre in a direction from there, turned as the scene.
 * A flying craft about to crash is drawn in the ground for a frame. The camera then is only lifted, and the answer is
 * where to put it back before the next call, so that the crash does not turn the view.
 */
export function orbitOverGround(
  controls: Pick<OrbitControls, 'object' | 'target' | 'update'>,
  centre: Vec3,
  groundRadius: (direction: Vec3) => number,
  flying = false,
): Vector3 | null {
  // First, as a fast drag takes a far camera hundreds of metres in one update.
  controls.update()
  const { object: { position }, target } = controls
  const [x, y, z] = centre
  const leastRadius = () => groundRadius([position.x - x, position.y - y, position.z - z]) + LEAST_CAMERA_HEIGHT
  const room = () => Math.hypot(position.x - x, position.y - y, position.z - z) - leastRadius()

  const up = new Vector3(target.x - x, target.y - y, target.z - z)
  let under = room()
  const kept = flying && under < 0 && up.length() < groundRadius([up.x, up.y, up.z]) ? position.clone() : null
  // Lifting it instead would bring it closer to the target, which the controls would take for a zoom.
  if (under < 0 && !kept) {
    const offset = position.clone().sub(target)
    const axis = offset.clone().cross(up).normalize()
    // Straight below its target, any way up will do.
    if (axis.lengthSq() === 0) axis.set(up.y, -up.x, 0).normalize()
    const swing = (angle: number) => position.copy(offset).applyAxisAngle(axis, angle).add(target)
    let low = 0
    let high = offset.angleTo(up)
    let over = 0
    for (let round = 0; round < SWING_ROUNDS; round++) {
      const middle = (low + high) / 2
      swing(middle)
      const now = room()
      if (now < 0) [low, under] = [middle, now]
      else [high, over] = [middle, now]
    }
    swing(low + (high - low) * under / (under - over))
  }
  clampOutsideSphere(position, x, y, z, leastRadius())
  controls.object.lookAt(target)
  return kept
}
