import { describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three'
import moonLanding from '../../../public/data/scenarios/moon-landing.json'
import type { PartInstance } from '../../sim/types'
import type { PartDefinition } from '../../sim/vehicle/parts'
import { VehicleStructure } from '../../sim/vehicle/structure'
import { craftOutline } from '../craftShadow'

const { parts, partDefs } = structuredClone(moonLanding.vehicles[0]) as unknown as { parts: PartInstance[]; partDefs: [string, PartDefinition][] }
const craft = new VehicleStructure(parts, new Map(partDefs))
const outline = (orientation: Quaternion) => craftOutline({ parts, partDefs }, {
  orientation: orientation.toArray(),
  centerOfMass: craft.aggregate().centerOfMass,
  groundClearance: craft.groundClearance(),
})
// Mounted 6 m up the stage, which is 8 m long with a bell of 1.92 m; the capsule is 4 m long.
const LENGTH = 4 + 1.92 + 6 + 2

describe('craftOutline', () => {
  it('reaches from the ground a landed craft stands on to its nose', () => {
    const { foot, nose, radius } = outline(new Quaternion())
    expect(foot.z - radius).toBeCloseTo(-craft.groundClearance(), 6)
    expect(nose.z + radius - (foot.z - radius)).toBeCloseTo(LENGTH, 6)
    expect(radius).toBe(1.6)
  })

  it('turns with the craft about its centre of mass', () => {
    const turn = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 1.1)
    const upright = outline(new Quaternion())
    const { foot, nose } = outline(turn)
    expect(foot.distanceTo(upright.foot.applyQuaternion(turn))).toBeCloseTo(0, 9)
    expect(nose.distanceTo(upright.nose.applyQuaternion(turn))).toBeCloseTo(0, 9)
  })

  it('stands a craft without parts on its tracked point', () => {
    const { foot, nose, radius } = craftOutline(undefined, { orientation: [0, 0, 0, 1] })
    expect(foot.z - radius).toBeCloseTo(0, 9)
    expect(nose.z + radius).toBeCloseTo(16, 9)
  })
})
