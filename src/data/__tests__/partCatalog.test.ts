import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { PartDefinition } from '../../sim/vehicle/parts'
import { resolvePartTransforms } from '../../sim/vehicle/aggregation'
import type { PartInstance } from '../../sim/types'
import { PART_CATALOG, partDefsFor } from '../partCatalog'

const scenarios = import.meta.glob<{ vehicles?: { parts?: PartInstance[] }[] }>('../../../public/data/scenarios/*.json', { eager: true, import: 'default' })
const crafts = Object.entries(scenarios).flatMap(([path, { vehicles = [] }]) => vehicles.flatMap(({ parts }) => (parts ? [[path.split('/').at(-1)!, parts] as const] : [])))
const models = 'public/models/parts/'

describe('the parts catalogue', () => {
  it.each(crafts)('has every part of %s', (_, parts) => {
    expect(() => partDefsFor(parts)).not.toThrow()
  })

  it('names a part it does not have', () => {
    expect(() => partDefsFor([{ defId: 'warp-drive' }])).toThrow('warp-drive')
  })

  it('lets a saved scene keep its own parts', () => {
    const own = { ...PART_CATALOG.get('booster')!, dryMass: 1 }
    expect(partDefsFor([{ defId: 'booster' }, { defId: 'booster' }, { defId: 'upper' }], [['booster', own]])).toEqual([['booster', own], ['upper', PART_CATALOG.get('upper')]])
  })

  it.each([...PART_CATALOG.values()].filter(({ meshId }) => meshId))('$id is as large as its model', ({ meshId, farMeshId, render }) => {
    expect(JSON.parse(readFileSync(`${models}${meshId}.params.json`, 'utf8'))).toMatchObject({ radius: render!.radius, length: render!.length })
    for (const id of [meshId, farMeshId ?? meshId]) expect(existsSync(`${models}${id}.glb`)).toBe(true)
  })

  it.each([...PART_CATALOG.values()].filter(({ attachPoints }) => attachPoints))('$id is joined at its ends', ({ attachPoints, render }: PartDefinition) => {
    for (const { position, normal, width } of attachPoints!) {
      expect(position[2]).toBeCloseTo(normal[2] * render!.length! / 2, 9)
      expect(width).toBe(render!.radius! * 2)
    }
  })

  it('stacks the kit\'s first stage face to face', () => {
    const parts = crafts.find(([name]) => name === 'mercury-first-stage.json')![1]
    const places = resolvePartTransforms(parts)
    const face = (part: string, point: string) => places.get(part)!.position[2] + PART_CATALOG.get(parts.find(({ instanceId }) => instanceId === part)!.defId)!.attachPoints!.find(({ id }) => id === point)!.position[2]
    expect(face('engine', 'top')).toBeCloseTo(face('tank', 'bottom'), 9)
  })
})
