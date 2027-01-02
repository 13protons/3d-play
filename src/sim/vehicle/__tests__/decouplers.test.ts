import { describe, expect, it } from 'vitest'
import orbit from '../../../../public/data/scenarios/mercury-orbit.json'
import { partDefsFor } from '../../../data/partCatalog'
import { craftOf } from '../../../data/__fixtures__/craftOf'
import type { PartInstance } from '../../types'
import { VehicleStructure } from '../structure'

const rocket = () => craftOf(orbit).parts
const structure = (parts: PartInstance[]) => new VehicleStructure(parts, new Map(partDefsFor(parts)))

describe('decouplers', () => {
  it('drop what hangs on their far side, and push what stays', () => {
    const craft = structure(rocket())
    expect(craft.separationPush()).toBe(8000)
    expect(craft.stage()).toEqual(['interstage', 'large-tank', 'booster-engine'])
    expect(craft.separationPush()).toBe(1500)
    expect(craft.stage()).toEqual(['decoupler', 'tank-2', 'tank-1', 'upper-engine'])
    expect(craft.aggregate().mass).toBe(1400)
    expect(craft.separationPush()).toBe(0)
    expect(craft.stage()).toEqual([])
  })

  it('go by the joints, not by the stage numbers', () => {
    const parts = rocket()
    // An engine of the first stage that is bolted to the upper one stays.
    parts.find(({ instanceId }) => instanceId === 'upper-engine')!.stage = 0
    expect(structure(parts).stage()).toEqual(['interstage', 'large-tank', 'booster-engine'])
  })

  it('leave the stage to its number where they have nothing to cut', () => {
    const parts = rocket()
    // The joint is at the other end.
    parts.find(({ instanceId }) => instanceId === 'interstage')!.myAttachPointId = 'bottom'
    const craft = structure(parts)
    expect(craft.separationPush()).toBe(0)
    expect(craft.stage()).toEqual(['interstage', 'large-tank', 'booster-engine'])
  })

  it('cut the same joint when the booster is the root, as in scenes saved before the ship files', () => {
    const parts = rocket()
    const ids = parts.map(({ instanceId }) => instanceId)
    const turned = parts.map((part, i): PartInstance => {
      const below = parts[i + 1]
      return { ...part, parentInstanceId: below ? ids[i + 1] : null, parentAttachPointId: below?.myAttachPointId ?? null, myAttachPointId: below?.parentAttachPointId ?? 'root' }
    })
    expect(structure(turned).stage()).toEqual(['interstage', 'large-tank', 'booster-engine'])
  })
})
