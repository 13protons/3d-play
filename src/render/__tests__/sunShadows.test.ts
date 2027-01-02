import { BoxGeometry, Group, Matrix4, Mesh, Scene, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { RENDER_LAYERS } from '../renderLayers'
import { aimShadow, BESIDE, castersRadius, craftShadowMap, padShadowMap, stillShadow, towardSun } from '../sunShadows'

describe('castersRadius', () => {
  function sceneWith(...casters: { away: number; layer?: number; castShadow?: boolean; beside?: boolean }[]) {
    const scene = new Scene()
    for (const { away, layer = RENDER_LAYERS.vehicle, castShadow = true, beside = false } of casters) {
      const mesh = new Mesh(new BoxGeometry(2, 2, 2))
      mesh.position.x = away
      mesh.layers.set(layer)
      mesh.castShadow = castShadow
      const craft = new Group().add(mesh)
      craft.userData[BESIDE] = beside
      scene.add(craft)
    }
    scene.updateMatrixWorld()
    return scene
  }

  it('reaches around the craft and a stage that falls near it', () => {
    expect(castersRadius(sceneWith({ away: 0 }, { away: 20 }))).toBeCloseTo(20 + Math.sqrt(3))
  })

  it('leaves out what is far, on another layer or casts nothing', () => {
    const scene = sceneWith({ away: 5 }, { away: 500, beside: true }, { away: 30, layer: RENDER_LAYERS.padShadow }, { away: 40, castShadow: false })
    expect(castersRadius(scene)).toBeCloseTo(5 + Math.sqrt(3))
  })

  it('takes in all of the player\'s craft, however long', () => {
    expect(castersRadius(sceneWith({ away: 0 }, { away: 90 }))).toBeCloseTo(90 + Math.sqrt(3))
  })
})

it('aims the picture so that the whole ball of casters is in it, and the ground behind', () => {
  towardSun.set(1, 2, -3).normalize()
  const center = new Vector3(10, -20, 5)
  aimShadow(craftShadowMap, center, 12)
  const { shadow } = craftShadowMap.light
  shadow.updateMatrices(craftShadowMap.light)
  const inPicture = (point: Vector3) => point.clone().applyMatrix4(shadow.camera.matrixWorldInverse).applyMatrix4(shadow.camera.projectionMatrix).toArray().every((v) => Math.abs(v) < 1.0001)
  for (const way of [[1, 0, 0], [0, 1, 0], [0, 0, 1], towardSun.toArray()]) {
    for (const side of [-12, 12]) expect(inPicture(new Vector3(...way).multiplyScalar(side).add(center))).toBe(true)
  }
  expect(inPicture(center.clone().addScaledVector(towardSun, -400))).toBe(true)
  expect(inPicture(center.clone().addScaledVector(towardSun, 30))).toBe(false)
})

it('takes the picture of what stands still anew only when the sun has moved there, and keeps it in place', () => {
  const { light } = padShadowMap
  const aim = stillShadow()
  const pad = (turn: number, x: number) => new Matrix4().makeRotationY(turn).setPosition(x, 0, 0)
  const frame = (at: Matrix4) => {
    aim(padShadowMap, new Vector3().setFromMatrixPosition(at), 73, at)
    const taken = light.shadow.needsUpdate
    // As the renderer does.
    if (taken) light.shadow.updateMatrices(light)
    light.shadow.needsUpdate = false
    return { taken, tower: new Vector3(10, 40, 5).applyMatrix4(at).applyMatrix4(light.shadow.matrix) }
  }
  towardSun.set(1, 2, -3).normalize()
  const first = frame(pad(0, 0))
  expect(first.taken).toBe(true)
  const climbed = frame(pad(1e-4, -900))
  expect(climbed.taken).toBe(false)
  expect(climbed.tower.distanceTo(first.tower)).toBeLessThan(1e-9)
  expect(frame(pad(0.01, -900)).taken).toBe(true)
})
