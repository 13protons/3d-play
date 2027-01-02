/** What is seen where two stages part: a flash, a ring of gas blown outward, and sparks. */
import { BufferAttribute, InstancedBufferGeometry, Quaternion, Vector3 } from 'three'
import type { Object3D } from 'three'
import { MeshBasicNodeMaterial } from 'three/webgpu'
import { cameraProjectionMatrix, cameraViewMatrix, cos, float, hash, instanceIndex, mix, modelWorldMatrix, positionGeometry, sin, varying, vec2, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { PartInstance } from '../sim/types'
import { resolvePartTransforms } from '../sim/vehicle/aggregation'
import { mat3MulVec, vec3Add, type Vec3 } from '../sim/vehicle/mat3'
import { ownNumber } from './ownNumber'
import { glowing, OVER_HAZE } from './overHaze'
import type { PartDefinition } from '../sim/vehicle/parts'

const [GAS, SPARKS] = [36, 24]
/** Seconds of the simulation. */
export const BURST_LIFE = 2.5

export const BURST_SQUARES = new InstancedBufferGeometry()
BURST_SQUARES.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3)).setIndex([0, 1, 2, 0, 2, 3])
BURST_SQUARES.instanceCount = 1 + GAS + SPARKS

/** Where a dropped piece was joined to the craft, and which way that faces, in the axes of its parts. */
export function jointOf(parts: PartInstance[], defs: ReadonlyMap<string, PartDefinition>): { at: Vec3; turn: Quaternion; radius: number } | null {
  const active = new Set(parts.filter((part) => part.active).map((part) => part.instanceId))
  const first = parts.find((part) => part.active && part.parentInstanceId !== null && !active.has(part.parentInstanceId))
  const transform = first && resolvePartTransforms(parts).get(first.instanceId)
  const face = first && defs.get(first.defId)?.attachPoints?.find(({ id }) => id === first.myAttachPointId)
  if (!transform || !face) return null
  return {
    at: vec3Add(transform.position, mat3MulVec(transform.rotation, face.position)),
    turn: new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(...mat3MulVec(transform.rotation, face.normal))),
    // The ring starts a little outside the face.
    radius: 0.75 * face.width,
  }
}

function buildBurst() {
  const [age, air, sunlight, radius] = ['age', 'air', 'sunlight', 'radius'].map(ownNumber)
  const u = { age, air, sunlight }
  const index = float(instanceIndex)
  // 1 for the one kind of square that each is for, and 0 for the others. No `select`, as three.js then works out shared
  // values inside one branch and misses them in the other.
  const flash = index.step(0.5).oneMinus()
  const spark = index.step(GAS + 0.5)
  const gas = float(1).sub(flash).sub(spark)
  const random = (n: number) => hash(instanceIndex.add(n * 101)) as unknown as Node<'float'>

  const around = index.mul(2.4)
  const speed = mix(random(1).mul(6).add(5), random(1).mul(9).add(4), spark)
  // Thick air soon stops the gas, and sparks less so.
  const drag = u.air.mul(mix(5, 1.5, spark)).add(0.01)
  const gone = drag.mul(u.age).negate().exp().oneMinus().div(drag).mul(speed)
  const way = vec3(cos(around), sin(around), random(2).sub(0.5).mul(0.9))
  const place = way.mul(gone).add(vec3(cos(around), sin(around), 0).mul(radius.mul(0.8))).mul(flash.oneMinus())

  const lives = flash.mul(0.22).add(spark.mul(random(3).mul(0.9).add(0.5))).add(gas.mul(mix(1, BURST_LIFE, u.air.mul(2).min(1))).mul(random(3).mul(0.4).add(0.6)))
  const left = u.age.div(lives).oneMinus().max(0)
  const width = flash.mul(radius).mul(2.6).add(spark.mul(0.07)).add(gas.mul(gone.mul(0.45).add(0.35)))
  const corner = positionGeometry.xy
  const material = new MeshBasicNodeMaterial({ ...OVER_HAZE })
  material.vertexNode = cameraProjectionMatrix.mul(cameraViewMatrix.mul(modelWorldMatrix.mul(vec4(place, 1))).add(vec4(vec2(corner).mul(width).mul(left.sign()), 0, 0)))

  const soft = varying(corner).length().oneMinus().max(0)
  // Gas thins as it spreads.
  const light = varying(
    vec3(14, 9, 5).mul(left.mul(left)).mul(flash)
      .add(vec3(6, 2.6, 0.7).mul(left).mul(spark))
      .add(vec3(0.6).mul(u.sunlight).mul(left.pow(1.5)).div(gone.mul(0.12).add(1)).mul(gas)),
  )
  material.colorNode = glowing(light.mul(soft.mul(soft)) as unknown as Node<'vec3'>)

  return material
}

/** For `BURST_SQUARES`, in the plane of the joint. All bursts share it. */
export const BURST = buildBurst()

/** Sets the burst that a mesh shows, `age` seconds after the stages parted, where they were joined `radius` metres wide from the middle. */
export function burst(mesh: Object3D, radius: number, age: number, air: number, sunlight: number): void {
  Object.assign(mesh.userData, { radius, age, air: Math.min(1, air), sunlight })
  mesh.visible = age >= 0 && age < BURST_LIFE
}
