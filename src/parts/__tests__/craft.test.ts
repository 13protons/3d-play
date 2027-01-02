import { Quaternion, Vector3 } from 'three'
import { expect, it } from 'vitest'
import { SHIPS } from '../../data/__fixtures__/craftOf'
import { PART_CATALOG } from '../../data/partCatalog'
import { joinedPose, nearestJoint } from '../../sim/vehicle/joints'
import { craftOf, shipOf, type BuiltPart } from '../craft'

it.each(Object.values(SHIPS))('keeps $name as it is when opened and saved', (ship) => {
  const craft = craftOf(ship)
  const saved = shipOf(ship.name, craft)
  const joints = ({ parts }: typeof ship) => parts.map(({ id, part, on, at, by, fuel }) => ({ id, part, on, at, by, fuel }))
  expect(joints(saved)).toEqual(joints(ship))
  craftOf(saved).forEach(({ position, rotation }, i) => {
    expect(position.distanceTo(craft[i].position)).toBeLessThan(0.002)
    expect(rotation.angleTo(craft[i].rotation)).toBeLessThan(1e-4)
  })
})

const LARGE = PART_CATALOG.get('large-tank')!
const places = [['fin', -3.2, 0.4, 2], ['fin', 0.3, 3.1, -4], ['short-tank', 0.1, 0.2, -LARGE.render!.length! / 2 - 1.5]] as const
it.each(places.flatMap((place) => [0, 75, 180, -120].map((turn) => [...place, turn] as const)))('keeps where a %s was put by hand at %d, %d, %d, turned %d degrees', (part, x, y, z, turn) => {
  const tank: BuiltPart = { id: 'tank', def: LARGE, position: new Vector3(3, -2, 5), rotation: new Quaternion(0.1, 0.7, -0.3, 0.4).normalize() }
  const def = PART_CATALOG.get(part)!
  const wall = part === 'fin'
  const out = wall ? new Vector3(x, y, 0).normalize() : new Vector3(0, 0, 1)
  const held = {
    def,
    position: new Vector3(x, y, z).applyQuaternion(tank.rotation).add(tank.position),
    rotation: tank.rotation.clone()
      .multiply(new Quaternion().setFromAxisAngle(out, turn * Math.PI / 180))
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), wall ? Math.atan2(y, x) : 0)),
  }
  const joint = nearestJoint([tank], held)!
  expect(joint.parentPoint.id).toBe(wall ? 'side' : 'bottom')
  const put: BuiltPart = { id: 'put', def, ...joinedPose(joint, held), joint: { parent: 'tank', parentPoint: joint.parentPoint.id, myPoint: joint.myPoint.id } }
  const [, after] = craftOf(shipOf('Test', [tank, put]))
  // The file starts from the tank standing straight in the middle.
  expect(after.position.applyQuaternion(tank.rotation).add(tank.position).distanceTo(put.position)).toBeLessThan(0.002)
  expect(tank.rotation.clone().multiply(after.rotation).angleTo(put.rotation)).toBeLessThan(1e-4)
})
