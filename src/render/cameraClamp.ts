import type { Vector3 } from 'three'
import type { OrbitControls } from 'three-stdlib'
import type { Vec3 } from '../sim/terrain/cube'

const LEAST_CAMERA_HEIGHT = 2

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
 * Moves the camera as the controls ask, then lifts it if that took it under the ground, still looking at its target.
 * `groundRadius` gives the ground's distance from the body's centre in a direction from there, turned as the scene.
 */
export function orbitOverGround(
  controls: Pick<OrbitControls, 'object' | 'target' | 'update'>,
  centre: Vec3,
  groundRadius: (direction: Vec3) => number,
): void {
  // First, as a fast drag takes a far camera hundreds of metres in one update.
  controls.update()
  const { position } = controls.object
  const [x, y, z] = centre
  clampOutsideSphere(position, x, y, z, groundRadius([position.x - x, position.y - y, position.z - z]) + LEAST_CAMERA_HEIGHT)
  controls.object.lookAt(controls.target)
}
