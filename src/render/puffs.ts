import { BufferAttribute, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Vector3 } from 'three'
import type { Object3D } from 'three'
import { MeshBasicNodeMaterial } from 'three/webgpu'
import { attribute, cameraProjectionMatrix, cameraViewMatrix, cos, float, instanceIndex, modelWorldMatrix, positionGeometry, sin, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { fromBodyFixed, toBodyFixed } from '../sim/terrain/bodyFrame'
import type { BodySpin } from '../sim/terrain/bodyFrame'
import { bodySurfaceOrientationEuler } from './rotation'

type Triple = [number, number, number]

/** Seconds of the simulation. */
const LIFE = 60
const EACH_SECOND = 30
const PUFFS = LIFE * EACH_SECOND
/** Metres across when it is left, at least; more when the craft is so fast that gaps would show. */
const WIDTH = 4

/**
 * Smoke, for now as plain white triangles. A puff stays where it was left, turning with the planet, so only that place
 * and the moment are kept; the shader makes it grow, fade and face the camera. One draw for all of them.
 */
export function buildPuffs() {
  const geometry = new InstancedBufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, 1, 0, -0.87, -0.5, 0, 0.87, -0.5, 0]), 3))
  // Where, in metres from the first puff and along the planet's own axes, and when.
  const places = new InstancedBufferAttribute(new Float32Array(PUFFS * 4), 4).setUsage(DynamicDrawUsage)
  const widths = new InstancedBufferAttribute(new Float32Array(PUFFS), 1).setUsage(DynamicDrawUsage)
  geometry.setAttribute('puff', places).setAttribute('puffWidth', widths)
  geometry.instanceCount = 0

  const now = uniform(0)
  const light = uniform(1)
  const puff = attribute<'vec4'>('puff', 'vec4')
  const age = now.sub(puff.w)
  const share = age.div(LIFE)
  const radius = attribute<'float'>('puffWidth', 'float').mul(0.5).mul(age.mul(0.5).add(0.3).min(1)).mul(age.mul(0.03).add(1)).mul(share.smoothstep(0.5, 1).oneMinus())
  const angle = float(instanceIndex).mul(2.4)
  const corner = positionGeometry.xy
  const turned = vec2(corner.x.mul(cos(angle)).sub(corner.y.mul(sin(angle))), corner.x.mul(sin(angle)).add(corner.y.mul(cos(angle))))
  const material = new MeshBasicNodeMaterial()
  material.vertexNode = cameraProjectionMatrix.mul(cameraViewMatrix.mul(modelWorldMatrix.mul(vec4(puff.xyz, 1))).add(vec4(turned.mul(radius), 0, 0)))
  material.colorNode = vec3(light)

  let left = 0
  let first: Triple = [0, 0, 0]
  let start = 0
  let lastTick: number | null = null
  let lastBody: BodySpin | null = null
  let lastTime = 0

  /**
   * Call it every frame. `above`: where the craft is from the planet's middle at any moment up to `time`. `out`: where
   * the smoke leaves, from the craft, or null for none now.
   */
  function update(body: BodySpin, time: number, above: (time: number) => Triple, out: Vector3 | null): void {
    // The clock also steps back a little when the game is paused.
    if (body !== lastBody || time < lastTime - 1) left = 0
    lastBody = body
    lastTime = time
    const tick = Math.floor(time * EACH_SECOND)
    if (out) {
      const leftAt = (i: number) => {
        const [x, y, z] = above(i / EACH_SECOND)
        return toBodyFixed([x + out.x, y + out.y, z + out.z], body, i / EACH_SECOND)
      }
      const from = Math.max((lastTick ?? tick - 1) + 1, tick - PUFFS + 1)
      let before = leftAt(from - 1)
      for (let i = from; i <= tick; i++) {
        const at = leftAt(i)
        if (!left) [first, start] = [at, i / EACH_SECOND]
        const slot = left++ % PUFFS
        places.setXYZW(slot, at[0] - first[0], at[1] - first[1], at[2] - first[2], i / EACH_SECOND - start)
        widths.setX(slot, Math.max(WIDTH, 1.5 * Math.hypot(at[0] - before[0], at[1] - before[1], at[2] - before[2])))
        places.addUpdateRange(slot * 4, 4)
        widths.addUpdateRange(slot, 1)
        places.needsUpdate = widths.needsUpdate = true
        before = at
      }
    }
    lastTick = tick
    geometry.instanceCount = Math.min(left, PUFFS)
    now.value = time - start
  }

  /** Puts the puffs where they belong around the craft, which is at `above` from the planet's middle, in this much light. */
  function place(object: Object3D, [x, y, z]: Triple, brightness = 1): void {
    light.value = brightness
    object.visible = left > 0
    if (!lastBody) return
    const at = fromBodyFixed(first, lastBody, lastTime)
    object.position.set(at[0] - x, at[1] - y, at[2] - z)
    object.rotation.set(...bodySurfaceOrientationEuler({ ...lastBody, simTime: lastTime }))
  }

  return { geometry, material, update, place }
}
