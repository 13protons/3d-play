import { describe, expect, it } from 'vitest'
import orbit from '../../../../public/data/scenarios/mercury-orbit.json'
import { partDefsFor } from '../../../data/partCatalog'
import type { PartInstance } from '../../types'
import { VehicleStructure } from '../structure'

const rocket = () => structuredClone(orbit.vehicles[0].parts) as unknown as PartInstance[]
const structure = (parts: PartInstance[]) => new VehicleStructure(parts, new Map(partDefsFor(parts)))

describe('decouplers', () => {
  it('drop what hangs on their far side, and push what stays', () => {
    const craft = structure(rocket())
    expect(craft.separationPush()).toBe(8000)
    expect(craft.stage()).toEqual(['booster-engine', 'large-tank', 'interstage'])
    expect(craft.separationPush()).toBe(1500)
    expect(craft.stage()).toEqual(['upper-engine', 'tank-1', 'tank-2', 'decoupler'])
    expect(craft.aggregate().mass).toBe(1400)
    expect(craft.separationPush()).toBe(0)
    expect(craft.stage()).toEqual([])
  })

  it('go by the joints, not by the stage numbers', () => {
    const parts = rocket()
    // An engine of the first stage that is bolted to the upper one stays.
    parts.find(({ instanceId }) => instanceId === 'upper-engine')!.stage = 0
    expect(structure(parts).stage()).toEqual(['booster-engine', 'large-tank', 'interstage'])
  })

  it('leave the stage to its number where they have nothing to cut', () => {
    const parts = rocket()
    // The joint is at the other end.
    parts.find(({ instanceId }) => instanceId === 'upper-engine')!.parentAttachPointId = 'bottom'
    const craft = structure(parts)
    expect(craft.separationPush()).toBe(0)
    expect(craft.stage()).toEqual(['booster-engine', 'large-tank', 'interstage'])
  })

  it('cut the same joint when the crew is the root', () => {
    const parts = rocket()
    const ids = parts.map(({ instanceId }) => instanceId)
    const turned = parts.map((part, i): PartInstance => {
      const above = parts[i + 1]
      return { ...part, parentInstanceId: above ? ids[i + 1] : null, parentAttachPointId: above?.myAttachPointId ?? null, myAttachPointId: above?.parentAttachPointId ?? 'root' }
    })
    expect(structure(turned).stage()).toEqual(['booster-engine', 'large-tank', 'interstage'])
  })
})
