import { partDefsFor } from '../../data/partCatalog'
import { describe, expect, it } from 'vitest'
import { Box3, BoxGeometry, Group, Mesh, Quaternion } from 'three'
import moonLanding from '../../../public/data/scenarios/moon-landing.json'
import ascent from '../../../public/data/scenarios/two-stage-ascent.json'
import { PART_SPECS } from '../../parts/builders/assemblies'
import type { PartId, PartSpec } from '../../parts/builders/assemblies'
import { resolvePartTransforms } from '../../sim/vehicle/aggregation'
import type { PartDefinition } from '../../sim/vehicle/parts'
import { VehicleStructure } from '../../sim/vehicle/structure'
import type { PartInstance } from '../../sim/types'

/** Metres from the centre of mass down to the lowest point of the meshes, as Vessel places them. */
function drawnDepth(parts: PartInstance[], defs: Map<string, PartDefinition>, centerOfMass: number): number {
  const craft = new Group()
  const transforms = resolvePartTransforms(parts)
  for (const part of parts.filter((p) => p.active)) {
    const { meshId, modules } = defs.get(part.defId)!
    const fin = modules.find((module) => module.kind === 'fin')
    const { build, defaults } = (fin ? { build: () => new Mesh(new BoxGeometry(fin.span, 0.1, fin.chord)), defaults: {} } : PART_SPECS[meshId as PartId]) as PartSpec<object>
    const mesh = build(defaults)
    mesh.position.set(...transforms.get(part.instanceId)!.position)
    craft.add(mesh)
  }
  return centerOfMass - new Box3().setFromObject(craft, true).min.z
}

describe('a craft on the ground', () => {
  it.each([['Moon Lander', moonLanding], ['Two-Stage Lifter', ascent]])('%s rests on its lowest drawn point in every stage', (_, scenario) => {
    const { parts } = structuredClone(scenario.vehicles[0]) as unknown as { parts: PartInstance[] }
    const partDefs = partDefsFor(parts)
    const defs = new Map(partDefs)
    const craft = new VehicleStructure(parts, defs)
    do {
      expect(craft.groundClearance()).toBeCloseTo(drawnDepth(parts, defs, craft.aggregate().centerOfMass[2]), 5)
    } while (craft.stage().length)
  })

  it('does not hang the bell of a sideways engine below it', () => {
    const engine: PartDefinition = {
      id: 'engine', meshId: 'upper', dryMass: 1, inertia: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      modules: [{ kind: 'engine', maxThrust: 1, isp: 1 }], render: { shape: 'cylinder', radius: 2, length: 2 },
    }
    const part = structuredClone(moonLanding.vehicles[0].parts[0]) as unknown as PartInstance
    const sideways = new Quaternion().setFromAxisAngle({ x: 1, y: 0, z: 0 } as never, Math.PI / 2).toArray()
    const craft = new VehicleStructure([{ ...part, defId: 'engine', localRotation: sideways as PartInstance['localRotation'] }], new Map([['engine', engine]]))
    expect(craft.groundClearance()).toBeCloseTo(1, 9)
  })
})
