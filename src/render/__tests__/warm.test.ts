import { Group, LOD, Mesh } from 'three'
import { expect, it } from 'vitest'
import { warm } from '../warm'

it('has hidden meshes drawn once without showing them, then puts all back', () => {
  const [root, hidden, lod] = [new Group(), new Group(), new LOD()]
  const [flame, near, far] = [new Mesh(), new Mesh(), new Mesh()]
  hidden.visible = false
  hidden.add(flame)
  lod.addLevel(near, 0).addLevel(far, 80)
  far.visible = false
  root.add(hidden, lod)
  const known = new WeakSet()

  const back = warm(root, known)
  const count = (mesh: Mesh) => (mesh as { count?: number }).count
  expect([hidden.visible, flame.visible, far.visible, lod.autoUpdate]).toEqual([true, true, true, false])
  expect([count(flame), count(far)]).toEqual([0, 0])
  expect(count(near)).not.toBe(0)
  back()
  expect([hidden.visible, far.visible, lod.autoUpdate, flame.frustumCulled]).toEqual([false, false, true, true])
  expect(count(flame)).toBe(count(near))

  warm(root, known)
  expect([hidden.visible, far.visible]).toEqual([false, false])
})
