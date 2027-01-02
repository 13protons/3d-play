/**
 * Ship files, `public/data/ships/<id>.json`: what a player chose when building, and nothing that follows from it.
 * Where the parts sit follows from the joints, and what the ship weighs from the parts. See src/parts/README.md.
 */
import { Quaternion, Vector3 } from 'three'
import type { PartInstance, VehicleAero } from '../sim/types'
import { PART_CATALOG } from './partCatalog'

export interface ShipPart {
  id: string
  /** Its name in the catalogue. */
  part: string
  stage: number
  /** The part it hangs on, listed before it. Only the first part has none. */
  on?: string
  /** The face of that part, or `side` for its wall. */
  at?: string
  /** Its own face that meets it. */
  by?: string
  /** On a wall: degrees round it from +X, and metres up from its middle. */
  angle?: number
  height?: number
  /** Degrees it is turned about the joint. */
  turn?: number
  /** Kilograms. Full without it. */
  fuel?: number
}

export interface Ship {
  format: number
  name: string
  /** The first is the one that flies to the end, such as the crew's pod. */
  parts: ShipPart[]
}

/** Raise this when a change would make older files read wrongly, and upgrade those here. */
const FORMAT = 1

/** Of a ship whose air is not measured yet; the worker takes the area from the parts still on it. */
const DRAG_COEFFICIENT = 0.4

const AHEAD = new Vector3(0, 0, 1)
const radians = (degrees: number) => degrees * Math.PI / 180

/** Where a part sits on the one it hangs on. */
function jointPose({ id, part, on, at, by, angle = 0, height = 0, turn = 0 }: ShipPart, parentPart: string): Pick<PartInstance, 'localPosition' | 'localRotation'> {
  const parent = PART_CATALOG.get(parentPart)!
  const mine = PART_CATALOG.get(part)!.attachPoints?.find((point) => point.id === by)
  const face = parent.attachPoints?.find((point) => point.id === at)
  const wall = at === 'side' ? parent.wall : undefined
  if (!mine) throw new Error(`"${id}" has no face called "${by}"`)
  if (!face && !wall) throw new Error(`"${on}" has no face called "${at}"`)

  // Turned round with its place on the wall first, so that it is not flipped over on the far side.
  const round = new Quaternion().setFromAxisAngle(AHEAD, wall ? radians(angle) : 0)
  const out = wall ? new Vector3(1, 0, 0).applyQuaternion(round) : new Vector3(...face!.normal)
  const spot = wall ? out.clone().multiplyScalar(wall.radius).setZ(height) : new Vector3(...face!.position)
  const flat = new Quaternion().setFromUnitVectors(new Vector3(...mine.normal).applyQuaternion(round), out.clone().negate())
  const rotation = new Quaternion().setFromAxisAngle(out, radians(turn)).multiply(flat).multiply(round).normalize()
  return {
    localPosition: spot.sub(new Vector3(...mine.position).applyQuaternion(rotation)).toArray(),
    localRotation: rotation.toArray() as [number, number, number, number],
  }
}

/** The ship as the simulation takes it. */
export function assembleShip({ format, name, parts }: Ship): { parts: PartInstance[]; resources: { dryMass: number; fuelMass: number }; aero: VehicleAero } {
  if (format !== FORMAT) throw new Error(`The ship "${name}" is in format ${format}; this version of the game reads format ${FORMAT}`)
  const partOf = new Map<string, string>()
  let [dryMass, fuelMass, referenceArea] = [0, 0, 0]
  const instances = parts.map((ship, index): PartInstance => {
    const { id, part, stage, on, at, by, fuel } = ship
    const def = PART_CATALOG.get(part)
    if (!def) throw new Error(`The ship "${name}" needs a part called "${part}", which this version of the game does not have`)
    if (partOf.has(id)) throw new Error(`The ship "${name}" has two parts called "${id}"`)
    const parentPart = on === undefined ? undefined : partOf.get(on)
    if (index > 0 && !parentPart) throw new Error(`"${id}" of the ship "${name}" hangs on "${on}", which is not listed before it`)
    partOf.set(id, part)
    const tank = def.modules.find((mod) => mod.kind === 'tank')
    const filled = tank ? fuel ?? tank.capacity : undefined
    dryMass += def.dryMass
    fuelMass += filled ?? 0
    referenceArea += def.dragArea ?? 0
    return {
      instanceId: id,
      defId: part,
      parentInstanceId: on ?? null,
      parentAttachPointId: at ?? null,
      myAttachPointId: by ?? 'root',
      ...(parentPart ? jointPose(ship, parentPart) : { localPosition: [0, 0, 0], localRotation: [0, 0, 0, 1] }),
      ...(filled !== undefined && { fuel: filled }),
      stage,
      active: true,
    }
  })
  return { parts: instances, resources: { dryMass, fuelMass }, aero: { model: 'simple-drag', dragCoefficient: DRAG_COEFFICIENT, referenceArea } }
}
