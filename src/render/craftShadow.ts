import { Quaternion, Vector3 } from 'three'
import { positionWorld, step, uniform } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { resolvePartTransforms } from '../sim/vehicle/aggregation'
import { useTrajectoriesStore } from '../state/trajectories'
import type { VehicleControlMeta } from '../state/trajectories'
import { useVehicleStore } from '../state/vehicle'
import type { VehicleModel } from '../state/vehicle'

/** Metres; how a craft without parts is drawn: 150 t of propellant behind 10 m² of front, as such scenarios have. */
export const SINGLE_BODY = { radius: 1.8, length: 16 }

/** A round-ended rod as long and wide as the craft: the middles of its two ends, in the craft-centred scene. */
interface CraftOutline { foot: Vector3; nose: Vector3; radius: number }

// shortcut: one rod for the whole craft, add one for each side part once craft have any
export function craftOutline(
  model: Pick<VehicleModel, 'parts' | 'partDefs'> | undefined,
  { orientation, centerOfMass: [x, y, z] = [0, 0, 0], groundClearance = 0 }: Pick<VehicleControlMeta, 'orientation' | 'centerOfMass' | 'groundClearance'>,
): CraftOutline {
  let { radius, length: top } = SINGLE_BODY
  if (model?.parts) {
    const transforms = resolvePartTransforms(model.parts)
    const defs = new Map(model.partDefs)
    radius = 0
    top = -groundClearance
    for (const part of model.parts) {
      const render = defs.get(part.defId)?.render
      if (!part.active || !render) continue
      radius = Math.max(radius, render.radius ?? 0)
      top = Math.max(top, transforms.get(part.instanceId)!.position[2] + (render.length ?? 0) / 2 - z)
    }
  }
  radius = Math.min(radius, (top + groundClearance) / 2)
  const turn = new Quaternion(...orientation)
  return {
    foot: new Vector3(-x, -y, radius - groundClearance).applyQuaternion(turn),
    nose: new Vector3(-x, -y, top - radius).applyQuaternion(turn),
    radius,
  }
}

export const craftUniforms = () => ({ foot: uniform(new Vector3()), nose: uniform(new Vector3()), radius: uniform(0) })
export type CraftUniforms = ReturnType<typeof craftUniforms>

/** Call it every frame. */
export function followCraft({ foot, nose, radius }: CraftUniforms): void {
  const { vehicles, vehicleControls } = useTrajectoriesStore.getState()
  const id = Object.keys(vehicles)[0]
  const controls = vehicleControls[id]
  if (!controls) return
  const outline = craftOutline(useVehicleStore.getState().models[id], controls)
  foot.value.copy(outline.foot)
  nose.value.copy(outline.nose)
  radius.value = outline.radius
}

/** How much of the sun a craft leaves to the ground at each fragment: 0 in its shadow, 1 beside it. */
export function sunPastCraft({ foot, nose, radius }: CraftUniforms, sunDirection: Node<'vec3'>, sunAngularRadius: Node<'float'>): Node<'float'> {
  const acrossLight = (vector: Node<'vec3'>) => vector.sub(sunDirection.mul(vector.dot(sunDirection)))
  const toFoot = foot.sub(positionWorld)
  const axis = nose.sub(foot)
  const flatAxis = acrossLight(axis)
  const along = acrossLight(toFoot).dot(flatAxis).negate().div(flatAxis.dot(flatAxis).max(1e-6)).clamp(0, 1)
  // The part of the craft that passes nearest the line to the sun.
  const nearest = toFoot.add(axis.mul(along)).toVar()
  const sunward = nearest.dot(sunDirection)
  const cover = sunCovered(acrossLight(nearest).length(), sunward.max(0), radius, flatAxis.length().div(2).add(radius), sunAngularRadius)
  return cover.oneMinus().max(step(sunward, 0))
}

/** The share of the sun hidden `aside` metres from the shadow's middle line, that far from a craft with these half sizes across the light. */
export function sunCovered(aside: Node<'float'>, distance: Node<'float'>, radius: Node<'float'>, halfLength: Node<'float'>, sunAngularRadius: Node<'float'>): Node<'float'> {
  const edge = distance.mul(sunAngularRadius).add(0.05)
  // Beyond some 340 m the sun looks wider than the craft, which then hides a share of it, less yet once it looks longer too.
  const most = radius.div(edge).min(1).mul(halfLength.div(edge).min(1))
  return aside.smoothstep(radius.sub(edge).abs(), radius.add(edge)).oneMinus().mul(most)
}
