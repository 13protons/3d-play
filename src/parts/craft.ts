/** The workshop's craft, whose parts have places, and ship files, which have only joints. */
import { Matrix4, Quaternion, Vector3 } from 'three'
import { PART_CATALOG } from '../data/partCatalog'
import { FORMAT, assembleShip, jointPose, type Ship, type ShipPart } from '../data/ship'
import { resolvePartTransforms } from '../sim/vehicle/aggregation'
import type { PartDefinition } from '../sim/vehicle/parts'

export interface BuiltPart {
  id: string
  def: PartDefinition
  position: Vector3
  rotation: Quaternion
  joint?: { parent: string; parentPoint: string; myPoint: string }
  /** What the file said that the workshop cannot change. */
  settings?: Pick<ShipPart, 'fuel' | 'lights' | 'cuts'>
}

const degrees = (radians: number) => radians * 180 / Math.PI
/** To a thousandth of a degree or a millimetre. */
const round = (value: number) => Math.round(value * 1000) / 1000 || 0

export function shipOf(name: string, craft: BuiltPart[]): Ship {
  const byId = new Map(craft.map((part) => [part.id, part]))
  return {
    format: FORMAT,
    name,
    parts: craft.map(({ id, def, position, rotation, joint, settings }): ShipPart => {
      if (!joint) return { id, part: def.id, ...(rotation.angleTo(new Quaternion()) > 1e-6 && { rotation: rotation.toArray() as ShipPart['rotation'] }), ...settings }
      const parent = byId.get(joint.parent)!
      const back = parent.rotation.clone().invert()
      const turned = back.clone().multiply(rotation)
      const face = def.attachPoints!.find((point) => point.id === joint.myPoint)!
      const meets = position.clone().sub(parent.position).applyQuaternion(back).add(new Vector3(...face.position).applyQuaternion(turned))
      const out = new Vector3(...face.normal).applyQuaternion(turned).negate()
      const ship: ShipPart = {
        id, part: def.id, on: joint.parent, at: joint.parentPoint, by: joint.myPoint,
        ...(joint.parentPoint === 'side' && { angle: round(degrees(Math.atan2(meets.y, meets.x))), height: round(meets.z) }),
      }
      const straight = new Quaternion(...jointPose(ship, parent.def.id).localRotation)
      const { x, y, z, w } = turned.multiply(straight.invert())
      const half = Math.atan2(new Vector3(x, y, z).dot(out), w)
      const turn = round(degrees(2 * half) - 360 * Math.round(half / Math.PI))
      return { ...ship, ...(turn && { turn }), ...settings }
    }),
  }
}

export function craftOf(ship: Ship): BuiltPart[] {
  const { parts } = assembleShip(ship)
  const places = resolvePartTransforms(parts)
  return ship.parts.map(({ id, part, on, at, by, fuel, lights, cuts }) => {
    const { position, rotation: [a, b, c, d, e, f, g, h, i] } = places.get(id)!
    return {
      id,
      def: PART_CATALOG.get(part)!,
      position: new Vector3(...position),
      rotation: new Quaternion().setFromRotationMatrix(new Matrix4().set(a, b, c, 0, d, e, f, 0, g, h, i, 0, 0, 0, 0, 1)),
      ...(on !== undefined && { joint: { parent: on, parentPoint: at!, myPoint: by! } }),
      settings: { ...(fuel !== undefined && { fuel }), ...(lights !== undefined && { lights }), ...(cuts !== undefined && { cuts }) },
    }
  })
}
