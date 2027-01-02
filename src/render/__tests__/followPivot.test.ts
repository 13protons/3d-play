import { Vector3 } from 'three'
import { expect, it } from 'vitest'
import { followPivot } from '../followPivot'

it('holds the view still on the craft when a stage drops, then turns about the new centre of mass', () => {
  const upright: [number, number, number, number] = [0, 0, 0, 1]
  const camera = new Vector3(40, 0, 0)
  const target = new Vector3()
  const whole = followPivot(null, { currentStage: 0, centerOfMass: [0, 0, -12], orientation: upright }, camera, target, 0)
  const nose = (com: number) => new Vector3(0, 0, 5 - com).sub(camera)
  const seen = nose(-12)
  const rest = { currentStage: 1, centerOfMass: [0, 0, -2] as [number, number, number], orientation: upright }
  let pivot = followPivot(whole, rest, camera, target, 1 / 60)
  expect(nose(-2).distanceTo(seen)).toBeCloseTo(0, 9)
  for (let i = 0; i < 300; i++) pivot = followPivot(pivot, rest, camera, target, 1 / 60)
  expect(target.length()).toBeLessThan(0.01)
  expect(camera.distanceTo(new Vector3(40, 0, 0))).toBeLessThan(0.01)

  const panned = new Vector3(0, 10, 0)
  target.add(panned)
  for (let i = 0; i < 60; i++) pivot = followPivot(pivot, rest, camera, target, 1 / 60)
  expect(target.distanceTo(panned)).toBeLessThan(0.01)
})
