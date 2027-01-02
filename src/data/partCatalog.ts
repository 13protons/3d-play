/** Every part a craft can be built from. Scenarios name them by `defId`. */
import type { PartDefinition } from '../sim/vehicle/parts'

const booster: PartDefinition = {
  id: 'booster',
  dryMass: 5000,
  meshId: 'booster',
  inertia: [200000, 0, 0, 0, 200000, 0, 0, 0, 10000],
  dragArea: 12,
  modules: [
    { kind: 'engine', maxThrust: 2_100_000, isp: 300, thrustSeaLevel: 1_850_000, ispSeaLevel: 265, position: [0, 0, -6], gimbalRange: 5 },
    { kind: 'tank', capacity: 90000 },
  ],
  render: { shape: 'cylinder', radius: 2, length: 12, color: '#b8bcc4' },
}

const capsule: PartDefinition = {
  id: 'capsule',
  dryMass: 1000,
  meshId: 'capsule',
  inertia: [8000, 0, 0, 0, 8000, 0, 0, 0, 3000],
  dragArea: 1,
  modules: [{ kind: 'reactionWheel', torque: [10000, 10000, 5000] }],
  render: { shape: 'cone', radius: 1.6, length: 4, color: '#e8b060' },
}

const definitions: PartDefinition[] = [
  booster,
  {
    ...booster,
    id: 'small-booster',
    modules: [
      { kind: 'engine', maxThrust: 1_200_000, isp: 300, thrustSeaLevel: 1_050_000, ispSeaLevel: 265, position: [0, 0, -6] },
      { kind: 'tank', capacity: 50000 },
    ],
  },
  {
    id: 'upper',
    dryMass: 2000,
    meshId: 'upper',
    inertia: [60000, 0, 0, 0, 60000, 0, 0, 0, 4000],
    dragArea: 2,
    modules: [
      { kind: 'engine', maxThrust: 600_000, isp: 340, thrustSeaLevel: 480_000, ispSeaLevel: 270, position: [0, 0, -4], gimbalRange: 4 },
      { kind: 'tank', capacity: 30000 },
    ],
    render: { shape: 'cylinder', radius: 1.6, length: 8, color: '#d8dce4' },
  },
  capsule,
  { ...capsule, id: 'capsule-without-wheels', modules: [] },
  {
    id: 'strake',
    dryMass: 50,
    inertia: [100, 0, 0, 0, 100, 0, 0, 0, 2],
    modules: [{ kind: 'fin', span: 0.8, chord: 5 }],
    render: { shape: 'box', radius: 0.4, length: 5, color: '#b8bcc4' },
  },
  {
    id: 'fin',
    dryMass: 100,
    inertia: [35, 0, 0, 0, 35, 0, 0, 0, 35],
    modules: [{ kind: 'fin', span: 2, chord: 2, steerRange: 15 }],
    render: { shape: 'box', radius: 1, length: 2, color: '#c0522d' },
  },

  // The Mercury kit, see src/parts/README.md. Weights and strengths are estimates after the Thor and Atlas.
  {
    id: 'large-tank',
    dryMass: 4500,
    meshId: 'large-tank',
    farMeshId: 'large-tank-far',
    // A thin-walled cylinder.
    inertia: [89400, 0, 0, 0, 89400, 0, 0, 0, 10100],
    dragArea: 7,
    modules: [{ kind: 'tank', capacity: 95000 }],
    render: { shape: 'cylinder', radius: 1.5, length: 15, color: '#d8d6cc' },
    attachPoints: [
      { id: 'top', position: [0, 0, 7.5], normal: [0, 0, 1], width: 3 },
      { id: 'bottom', position: [0, 0, -7.5], normal: [0, 0, -1], width: 3 },
    ],
    strength: { landingSpeed: 6, pull: 2_000_000, push: 5_000_000, bend: 1_500_000 },
    heatLimit: 600,
  },
  {
    id: 'booster-engine',
    dryMass: 1800,
    meshId: 'booster-engine',
    farMeshId: 'booster-engine-far',
    inertia: [3000, 0, 0, 0, 3000, 0, 0, 0, 1000],
    modules: [{
      kind: 'engine', maxThrust: 1_700_000, isp: 300, thrustSeaLevel: 1_500_000, ispSeaLevel: 265, position: [0, 0, -2.1], gimbalRange: 5,
      nozzle: { exitZ: -2.1, exitRadius: 0.95 }, lowestThrottle: 0.6, restarts: 0,
    }],
    render: { shape: 'cylinder', radius: 1.5, length: 4.2, color: '#9a9a96' },
    attachPoints: [{ id: 'top', position: [0, 0, 2.1], normal: [0, 0, 1], width: 3 }],
    strength: { landingSpeed: 4, pull: 1_000_000, push: 4_000_000, bend: 1_000_000 },
    heatLimit: 1200,
  },
]

export const PART_CATALOG: ReadonlyMap<string, PartDefinition> = new Map(definitions.map((def) => [def.id, def]))

/** The definitions of a craft's parts. Scenes saved before the catalogue bring their `own`, which come first. */
export function partDefsFor(parts: { defId: string }[], own: [string, PartDefinition][] = []): [string, PartDefinition][] {
  const brought = new Map(own)
  return [...new Set(parts.map((part) => part.defId))].map((id) => {
    const def = brought.get(id) ?? PART_CATALOG.get(id)
    if (!def) throw new Error(`No part is called "${id}"`)
    return [id, def]
  })
}
