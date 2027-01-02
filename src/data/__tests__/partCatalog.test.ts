import { existsSync, readFileSync } from 'node:fs'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { resolvePartTransforms } from '../../sim/vehicle/aggregation'
import { holds, jointsBetween } from '../../sim/vehicle/joints'
import { VehicleStructure } from '../../sim/vehicle/structure'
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

  it.each([...PART_CATALOG.values()])('$id is joined at its surface', ({ attachPoints, wall, render, modules }) => {
    const fin = modules.find((mod) => mod.kind === 'fin')
    for (const { id, position, normal } of attachPoints!) {
      // Under the edge of its top, not at an end.
      if (id === 'ring') continue
      const half = fin ? fin.span / 2 : render!.length! / 2
      expect(position).toEqual(normal.map((way) => way * half))
    }
    if (wall) expect(wall).toEqual({ radius: render!.radius, length: render!.length })
  })

  it.each(crafts)('drops the parts of %s by the same stages as its joints', (_, parts) => {
    const craft = new VehicleStructure(structuredClone(parts), new Map(partDefsFor(parts)))
    for (let stage = 0; craft.canStage(); stage++) {
      expect(craft.stage()).toEqual(parts.filter((part) => part.stage === stage).map(({ instanceId }) => instanceId))
    }
  })

  it.each(crafts)('joins every part of %s where it says, and flat', (_, parts) => {
    const placed = new Map([...resolvePartTransforms(parts)].map(([id, { position, rotation: [a, b, c, d, e, f, g, h, i] }]) => {
      const rotation = new Quaternion().setFromRotationMatrix(new Matrix4().set(a, b, c, 0, d, e, f, 0, g, h, i, 0, 0, 0, 0, 1))
      return [id, { def: PART_CATALOG.get(parts.find(({ instanceId }) => instanceId === id)!.defId)!, position: new Vector3(...position), rotation }]
    }))
    for (const { instanceId, parentInstanceId, parentAttachPointId, myAttachPointId } of parts) {
      if (!parentInstanceId) continue
      const joint = jointsBetween(placed.get(parentInstanceId)!, placed.get(instanceId)!).find(({ parentPoint, myPoint }) => parentPoint.id === parentAttachPointId && myPoint.id === myAttachPointId)
      expect(joint && holds(joint), instanceId).toBe(true)
    }
  })
})
