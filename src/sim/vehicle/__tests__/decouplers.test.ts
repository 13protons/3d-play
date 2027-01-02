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

  it('keep the fuel of one section from the engines of the other', () => {
    const parts = rocket()
    parts.find(({ instanceId }) => instanceId === 'upper-engine')!.lights = 0
    const craft = structure(parts)
    const fuel = () => craft.totalFuel()
    expect(craft.engines.map(({ instanceId }) => instanceId).sort()).toEqual(['booster-engine', 'upper-engine'])
    expect(craft.stageFuel()).toBe(fuel())
    // Until the first stage is dry, both burn; what the upper engine used is gone from the next stage.
    const [first, second] = craft.stageSummaries()
    const alone = structure(rocket()).stageSummaries()
    expect(second.wetMass).toBeLessThan(alone[1].wetMass)
    expect(first.dryMass - second.wetMass).toBeCloseTo(alone[0].dryMass - alone[1].wetMass, 6)
    expect(craft.stage()).toEqual(['interstage', 'large-tank', 'booster-engine'])
    expect(craft.engines.map(({ instanceId }) => instanceId)).toEqual(['upper-engine'])
    craft.drain(1e6)
    expect(fuel()).toBe(0)
  })

  it('leave a stage that only lights an engine with every part', () => {
    const parts = rocket()
    for (const part of parts) part.stage = 1
    parts.find(({ instanceId }) => instanceId === 'booster-engine')!.lights = 1
    parts.find(({ instanceId }) => instanceId === 'upper-engine')!.lights = 1
    const craft = structure(parts)
    expect(craft.engines).toEqual([])
    expect(craft.stage()).toEqual([])
    expect(craft.engines).toHaveLength(2)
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
