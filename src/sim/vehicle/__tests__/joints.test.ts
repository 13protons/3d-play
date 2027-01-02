import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { PART_CATALOG } from '../../../data/partCatalog'
import { holds, jointsBetween, joinedPose, nearestJoint, wouldStick, type PlacedPart } from '../joints'

const DEGREE = Math.PI / 180
const place = (id: string, position: [number, number, number], rotation = new Quaternion(), taken?: string[]): PlacedPart => ({ def: PART_CATALOG.get(id)!, position: new Vector3(...position), rotation, taken })
const turn = (axis: [number, number, number], degrees: number) => new Quaternion().setFromAxisAngle(new Vector3(...axis), degrees * DEGREE)
const tank = place('large-tank', [0, 0, 0])

/** Lets the part go, and checks that it then holds. */
function stuck(parents: PlacedPart[], part: PlacedPart) {
  const joint = nearestJoint(parents, part)!
  expect(wouldStick(joint)).toBe(true)
  const joined = { ...part, ...joinedPose(joint, part) }
  const after = jointsBetween(parents[joint.parent], joined).find(({ parentPoint, myPoint }) => parentPoint.id === joint.parentPoint.id && myPoint.id === joint.myPoint.id)!
  expect(holds(after)).toBe(true)
  return { joint, joined }
}

describe('joining parts', () => {
  it('pulls an engine flat onto the tank, however it is turned about the joint', () => {
    for (const degrees of [0, 15, 90, 180, 200]) {
      const { joint, joined } = stuck([tank], place('booster-engine', [0.3, -0.2, -10], turn([0, 0, 1], degrees)))
      expect([joint.parentPoint.id, joint.myPoint.id]).toEqual(['bottom', 'top'])
      expect(joined.position.distanceTo(new Vector3(0, 0, -9.6))).toBeLessThan(1e-9)
      expect(joined.rotation.angleTo(turn([0, 0, 1], degrees))).toBeLessThan(1e-6)
    }
  })

  it('straightens a part that is a little off, and refuses one that is not flat', () => {
    stuck([tank], place('booster-engine', [0, 0, -9.7], turn([1, 0, 0], 7)))
    const tilted = nearestJoint([tank], place('booster-engine', [0, 0, -9.7], turn([1, 0, 0], 20)))!
    expect(wouldStick(tilted)).toBe(false)
  })

  it('takes a tank by either end', () => {
    const { joint } = stuck([tank], place('large-tank', [0, 0, 15.2], turn([1, 0, 0], 180)))
    expect([joint.parentPoint.id, joint.myPoint.id]).toEqual(['top', 'top'])
  })

  it('takes a fin anywhere on the wall that it faces, and there only', () => {
    for (const degrees of [0, 45, 210]) {
      const out = new Vector3(2.7, 0, -3).applyQuaternion(turn([0, 0, 1], degrees)).toArray()
      const { joint, joined } = stuck([tank], place('fin', out, turn([0, 0, 1], degrees + 5)))
      expect(joint.parentPoint.id).toBe('side')
      expect(Math.hypot(joined.position.x, joined.position.y)).toBeCloseTo(2.5, 9)
      expect(joined.position.z).toBeCloseTo(-3, 9)
      expect(wouldStick(nearestJoint([tank], place('fin', out, turn([0, 0, 1], degrees + 90))) ?? { gap: Infinity } as never)).toBe(false)
    }
  })

  it('joins different widths by the narrower one', () => {
    const { joint } = stuck([place('booster', [0, 0, 0])], place('large-tank', [0, 0, 13.6]))
    expect(joint.width).toBe(3)
  })

  it('leaves out a face that is taken, and one out of reach', () => {
    expect(nearestJoint([{ ...tank, taken: ['bottom'] }], place('booster-engine', [0, 0, -9.6]))).toBeNull()
    expect(nearestJoint([tank], place('booster-engine', [0, 0, -12]))).toBeNull()
  })
})
