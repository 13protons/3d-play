/**
 * Ship files, `public/data/ships/<id>.json`: what a player chose when building, and nothing that follows from it.
 * Where the parts sit follows from the joints, and what the ship weighs from the parts. See src/parts/README.md.
 */
import { Quaternion, Vector3 } from 'three'
import type { PartInstance, VehicleAero } from '../sim/types'
import { cuttersOf, sectionsOf } from '../sim/vehicle/sections'
import { PART_CATALOG } from './partCatalog'

export interface ShipPart {
  id: string
  /** Its name in the catalogue. */
  part: string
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
  /** Of the first part only: how it is turned (a quaternion), with the ship standing nose up along +Z. */
  rotation?: [number, number, number, number]
  /** Kilograms. Full without it. */
  fuel?: number
  /** The stage its engine lights in, counted from 0. Without it, once nothing farther from the crew hangs on its section. */
  lights?: number
  /** The stage at whose end its decoupler cuts. Without it, the sections farthest from the crew go first. */
  cuts?: number
}

export interface Ship {
  format: number
  name: string
  /** The first with a crew flies to the end, or the very first if none has. */
  parts: ShipPart[]
}

/** Raise this when a change would make older files read wrongly, and upgrade those here. */
export const FORMAT = 1

/** Of a ship whose air is not measured yet; the worker takes the area from the parts still on it. */
const DRAG_COEFFICIENT = 0.4

const AHEAD = new Vector3(0, 0, 1)
const radians = (degrees: number) => degrees * Math.PI / 180

/** Where a part sits on the one it hangs on. */
export function jointPose({ id, part, on, at, by, angle = 0, height = 0, turn = 0 }: ShipPart, parentPart: string): Pick<PartInstance, 'localPosition' | 'localRotation'> {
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

/** Works out from the joints when each part drops, each engine lights and each decoupler cuts. Parents come first. */
function setStages(parts: PartInstance[], chosen: ShipPart[]): void {
  const sections = sectionsOf(parts, PART_CATALOG)
  const byId = new Map(parts.map((part, i) => [part.instanceId, { part, chosen: chosen[i] }]))
  // The joints that are cut, each between two sections.
  const joints = parts.filter((part, i) => i > 0 && sections.get(part.instanceId) === part.instanceId).map((part) => {
    const parent = byId.get(part.parentInstanceId!)!.part
    return { ends: [part.instanceId, sections.get(parent.instanceId)!], cutters: cuttersOf(part, parent, PART_CATALOG) }
  })
  // The crew need not be in the part that the ship was built from.
  const kept = sections.get((parts.find(({ defId }) => PART_CATALOG.get(defId)!.crew) ?? parts[0]).instanceId)!
  const depth = new Map([[kept, 0]])
  const hanging: { section: string; on: string; cutters: PartInstance[] }[] = []
  for (const on of depth.keys()) for (const { ends, cutters } of joints) {
    const section = ends.find((end) => end !== on)!
    if (!ends.includes(on) || depth.has(section)) continue
    depth.set(section, depth.get(on)! + 1)
    hanging.push({ section, on, cutters })
  }
  const deepest = Math.max(...depth.values())

  const drops = new Map([[kept, Infinity]])
  const clear = new Map<string, number>()
  for (const { section, on, cutters } of hanging) {
    const asked = cutters.flatMap(({ instanceId }) => byId.get(instanceId)!.chosen.cuts ?? [])
    const cut = asked.length ? Math.min(...asked) : deepest - depth.get(section)!
    // One that has gone by then has nothing left to push.
    if (cut < drops.get(on)!) for (const part of cutters) part.cuts = cut
    drops.set(section, Math.min(cut, drops.get(on)!))
    clear.set(on, Math.max(clear.get(on) ?? 0, cut + 1))
  }
  for (const part of parts) {
    if (!PART_CATALOG.get(part.defId)!.modules.some(({ kind }) => kind === 'engine')) continue
    const section = sections.get(part.instanceId)!
    // One with nothing beyond it, such as an escape tower on the nose, waits for those as far out as itself.
    part.lights = byId.get(part.instanceId)!.chosen.lights ?? clear.get(section) ?? Math.min(deepest - depth.get(section)!, drops.get(section)!)
  }
  const last = Math.max(0, ...[...drops.values()].filter(Number.isFinite).map((stage) => stage + 1), ...parts.map(({ lights = 0 }) => lights))
  for (const part of parts) part.stage = Math.min(last, drops.get(sections.get(part.instanceId)!)!)
}

/** The ship as the simulation takes it. */
export function assembleShip({ format, name, parts }: Ship): { parts: PartInstance[]; resources: { dryMass: number; fuelMass: number }; aero: VehicleAero } {
  if (format !== FORMAT) throw new Error(`The ship "${name}" is in format ${format}; this version of the game reads format ${FORMAT}`)
  if (!parts.length) throw new Error(`The ship "${name}" has no parts`)
  const partOf = new Map<string, string>()
  let [dryMass, fuelMass, referenceArea] = [0, 0, 0]
  const instances = parts.map((ship, index): PartInstance => {
    const { id, part, on, at, by, fuel } = ship
    const def = PART_CATALOG.get(part)
    if (!def) throw new Error(`The ship "${name}" needs a part called "${part}", which this version of the game does not have`)
    if ([ship.lights, ship.cuts].some((stage) => stage !== undefined && !(Number.isInteger(stage) && stage >= 0))) throw new Error(`"${id}" of the ship "${name}" has a stage that is not a whole number`)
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
      ...(parentPart ? jointPose(ship, parentPart) : { localPosition: [0, 0, 0], localRotation: ship.rotation ?? [0, 0, 0, 1] }),
      ...(filled !== undefined && { fuel: filled }),
      // Until setStages.
      stage: 0,
      active: true,
    }
  })
  setStages(instances, parts)
  return { parts: instances, resources: { dryMass, fuelMass }, aero: { model: 'simple-drag', dragCoefficient: DRAG_COEFFICIENT, referenceArea } }
}
