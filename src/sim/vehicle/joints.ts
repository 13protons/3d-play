/**
 * Where parts can be joined: two faces hold where they touch and lie flat
 * against each other. How a part is turned about the joint is free, and so is
 * the width; the narrower face sets the strength.
 */
import { Quaternion, Vector3 } from 'three'
import type { AttachPoint, PartDefinition } from './parts'

export interface PlacedPart {
  def: PartDefinition
  position: Vector3
  rotation: Quaternion
  /** Its faces that are in use. A wall always has room. */
  taken?: string[]
}

/** A face, or the spot of a wall, in the craft's frame. */
export interface Face { id: string; position: Vector3; normal: Vector3; width: number }

export interface Joint {
  /** Of the two parts that meet. */
  parentPoint: Face
  myPoint: Face
  /** Metres between them, and radians from lying flat. */
  gap: number
  tilt: number
  width: number
}

/** How close to a face a part catches it (m). */
export const REACH = 1
/** How far from flat it still does, and is then straightened. Turned in steps of 15°, one step is always near enough. */
export const CATCH_TILT = 8 * Math.PI / 180

/** What a finished joint may be off by. */
const HOLD_GAP = 0.01
const HOLD_TILT = 0.5 * Math.PI / 180

/** The part's flat faces that are free. */
export function facesOf({ def, position, rotation, taken = [] }: PlacedPart): Face[] {
  return (def.attachPoints ?? []).filter(({ id }) => !taken.includes(id)).map((point: AttachPoint) => ({
    id: point.id,
    position: new Vector3(...point.position).applyQuaternion(rotation).add(position),
    normal: new Vector3(...point.normal).applyQuaternion(rotation),
    width: point.width,
  }))
}

/** The spot of a part's wall nearest to a place. */
function wallNear({ def: { wall }, position, rotation }: PlacedPart, to: Vector3): Face | null {
  if (!wall) return null
  const local = to.clone().sub(position).applyQuaternion(rotation.clone().invert())
  const normal = new Vector3(local.x, local.y, 0)
  if (normal.lengthSq() < 1e-12) return null
  normal.normalize()
  const spot = normal.clone().multiplyScalar(wall.radius).setZ(Math.min(wall.length / 2, Math.max(-wall.length / 2, local.z)))
  return { id: 'side', position: spot.applyQuaternion(rotation).add(position), normal: normal.applyQuaternion(rotation), width: Infinity }
}

/** Every way two parts could meet, by the faces of `part` on those and the wall of `parent`. */
export function jointsBetween(parent: PlacedPart, part: PlacedPart): Joint[] {
  const ends = facesOf(parent)
  return facesOf(part).flatMap((myPoint) => {
    const wall = wallNear(parent, myPoint.position)
    return [...ends, ...(wall ? [wall] : [])].map((parentPoint) => ({
      parentPoint,
      myPoint,
      gap: parentPoint.position.distanceTo(myPoint.position),
      tilt: parentPoint.normal.angleTo(myPoint.normal.clone().negate()),
      width: Math.min(parentPoint.width, myPoint.width),
    }))
  })
}

/** Whether a finished joint holds. */
export function holds({ gap, tilt }: Joint): boolean {
  return gap <= HOLD_GAP && tilt <= HOLD_TILT
}

/** Whether a part let go here would stick. */
export function wouldStick({ gap, tilt }: Joint): boolean {
  return gap <= REACH && tilt <= CATCH_TILT
}

/** The joint within reach that a part let go now would make, or else the nearest one that is not flat enough. */
export function nearestJoint(parents: PlacedPart[], part: PlacedPart): (Joint & { parent: number }) | null {
  return parents
    .flatMap((parent, index) => jointsBetween(parent, part).map((joint) => ({ ...joint, parent: index })))
    .filter(({ gap }) => gap <= REACH)
    .sort((a, b) => Number(wouldStick(b)) - Number(wouldStick(a)) || a.gap - b.gap)[0] ?? null
}

/** Where the part sits once joined: straightened by the least turn, its face on the other. */
export function joinedPose({ parentPoint, myPoint }: Joint, { position, rotation }: PlacedPart): { position: Vector3; rotation: Quaternion } {
  const straighten = new Quaternion().setFromUnitVectors(myPoint.normal, parentPoint.normal.clone().negate())
  return {
    position: position.clone().sub(myPoint.position).applyQuaternion(straighten).add(parentPoint.position),
    rotation: straighten.multiply(rotation).normalize(),
  }
}
