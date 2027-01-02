import { partDefsFor } from '../../data/partCatalog'
import { describe, expect, it } from 'vitest'
import scenario from '../../../public/data/scenarios/two-stage-ascent.json'
import { applyPartSizes } from '../vehicle/partSizing'
import type { PartInstance } from '../types'
import type { PartDefinition } from '../vehicle/parts'

const vehicle = scenario.vehicles[0]
const parts = vehicle.parts as unknown as PartInstance[]
const partDefs = partDefsFor(vehicle.parts)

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

  it('keeps strakes on the skin of a wider booster, and engines at the nozzle of a longer one', () => {
    const sized = applyPartSizes(parts, partDefs, { booster: { radius: 3, length: 16 } })
    const strake = sized.parts.find(({ defId }) => defId === 'strake')!.localPosition
    const before = parts.find(({ defId }) => defId === 'strake')!.localPosition
    expect(Math.hypot(strake[0], strake[1])).toBeCloseTo(Math.hypot(before[0], before[1]) + 1, 6)
    const nozzle = (defs: [string, PartDefinition][]) => new Map(defs).get('booster')!.modules.flatMap((mod) => (mod.kind === 'engine' ? [mod.position![2]] : []))[0]
    expect(nozzle(sized.partDefs)).toBeCloseTo(nozzle(partDefs) - 2, 6)
  })

  it('leaves parts stacked on the end of a wider booster where they are', () => {
    const nudged = parts.map((part) => (part.defId === 'strake' ? { ...part, localPosition: [0.4, 0, -7] as [number, number, number] } : part))
    const sized = applyPartSizes(nudged, partDefs, { booster: { radius: 1.5, length: 12 } })
    expect(sized.parts.find(({ defId }) => defId === 'strake')!.localPosition).toEqual([0.4, 0, -7])
  })

  it('ignores unusable sizes', () => {
    expect(applyPartSizes(parts, partDefs, { booster: { radius: 0, length: NaN } })).toEqual({ parts, partDefs })
  })
})
