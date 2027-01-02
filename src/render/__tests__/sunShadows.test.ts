import { BoxGeometry, Mesh, Scene, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { RENDER_LAYERS } from '../renderLayers'
import { aimShadow, castersRadius, craftShadowMap, towardSun } from '../sunShadows'

describe('castersRadius', () => {
  function sceneWith(...casters: { away: number; layer?: number; castShadow?: boolean }[]) {
    const scene = new Scene()
    for (const { away, layer = RENDER_LAYERS.vehicle, castShadow = true } of casters) {
      const mesh = new Mesh(new BoxGeometry(2, 2, 2))
      mesh.position.x = away
      mesh.layers.set(layer)
      mesh.castShadow = castShadow
      scene.add(mesh)
    }
    scene.updateMatrixWorld()
    return scene
  }

  it('reaches around the craft and a stage that falls near it', () => {
    expect(castersRadius(sceneWith({ away: 0 }, { away: 20 }))).toBeCloseTo(20 + Math.sqrt(3))
  })

  it('leaves out what is far, on another layer or casts nothing', () => {
    const scene = sceneWith({ away: 5 }, { away: 500 }, { away: 30, layer: RENDER_LAYERS.padShadow }, { away: 40, castShadow: false })
    expect(castersRadius(scene)).toBeCloseTo(5 + Math.sqrt(3))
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
