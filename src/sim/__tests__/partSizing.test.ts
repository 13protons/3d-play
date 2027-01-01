import { describe, expect, it } from 'vitest'
import scenario from '../../../public/data/scenarios/two-stage-ascent.json'
import { applyPartSizes } from '../vehicle/partSizing'
import type { PartInstance } from '../types'
import type { PartDefinition } from '../vehicle/parts'

const vehicle = scenario.vehicles[0]
const parts = vehicle.parts as unknown as PartInstance[]
const partDefs = vehicle.partDefs as unknown as [string, PartDefinition][]

describe('applyPartSizes', () => {
  it('changes nothing at the authored sizes', () => {
    const sized = applyPartSizes(parts, partDefs, { booster: { radius: 2, length: 12 } })
    expect(sized).toEqual({ parts, partDefs })
  })

  it('moves the part above so a longer booster still meets it, and the strakes with its tail', () => {
    const sized = applyPartSizes(parts, partDefs, { booster: { radius: 2, length: 16 } })
    expect(sized.parts.map((p) => p.localPosition[2])).toEqual([0, 12, 6, -5.5, -5.5, -5.5, -5.5])
    expect(new Map(sized.partDefs).get('booster')!.render!.length).toBe(16)
  })

  it('scales drag area with the cross-section', () => {
    const sized = applyPartSizes(parts, partDefs, { booster: { radius: 4, length: 12 } })
    expect(new Map(sized.partDefs).get('booster')!.dragArea).toBe(48)
  })

  it('ignores unusable sizes', () => {
    expect(applyPartSizes(parts, partDefs, { booster: { radius: 0, length: NaN } })).toEqual({ parts, partDefs })
  })
})
