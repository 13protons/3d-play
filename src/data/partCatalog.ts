/** Every part a craft can be built from. Scenarios name them by `defId`. */
import type { AttachPoint, PartDefinition, PartLamp } from '../sim/vehicle/parts'

/** Faces at both ends of a part that is centred on its length. */
const ends = (length: number, width: number): AttachPoint[] => [
  { id: 'top', position: [0, 0, length / 2], normal: [0, 0, 1], width },
  { id: 'bottom', position: [0, 0, -length / 2], normal: [0, 0, -1], width },
]

/** Two red lights across from each other, just off a wall. */
const redLamps = (radius: number, height: number): PartLamp[] =>
  [1, -1].map((side) => ({ kind: 'red', position: [side * (radius + 0.08), 0, height] }))

/** The edge of a fin that lies on a wall. */
const root = (span: number, chord: number): AttachPoint[] => [{ id: 'root', position: [-span / 2, 0, 0], normal: [-1, 0, 0], width: chord }]

const booster: PartDefinition = {
  id: 'booster',
  dryMass: 5000,
  meshId: 'booster',
  inertia: [200000, 0, 0, 0, 200000, 0, 0, 0, 10000],
  dragArea: 12,
  modules: [
    { kind: 'engine', maxThrust: 2_100_000, isp: 300, thrustSeaLevel: 1_850_000, ispSeaLevel: 265, position: [0, 0, -6], gimbalRange: 5 },
    { kind: 'tank', capacity: 90000 },
    { kind: 'decoupler', cuts: 'top', push: 0 },
  ],
  render: { shape: 'cylinder', radius: 2, length: 12, color: '#b8bcc4' },
  lamps: redLamps(2, 5),
  attachPoints: ends(12, 4),
  wall: { radius: 2, length: 12 },
}

const capsule: PartDefinition = {
  id: 'capsule',
  dryMass: 1000,
  meshId: 'capsule',
  inertia: [8000, 0, 0, 0, 8000, 0, 0, 0, 3000],
  dragArea: 1,
  crew: true,
  // It lets go of whatever it stands on.
  modules: [{ kind: 'reactionWheel', torque: [10000, 10000, 5000] }, { kind: 'decoupler', cuts: 'bottom', push: 0 }],
  render: { shape: 'cone', radius: 1.6, length: 4, color: '#e8b060' },
  // It has a pointed top.
  attachPoints: [{ id: 'bottom', position: [0, 0, -2], normal: [0, 0, -1], width: 3.2 }],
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
    lamps: redLamps(1.6, 3),
    attachPoints: ends(8, 3.2),
    wall: { radius: 1.6, length: 8 },
  },
  capsule,
  { ...capsule, id: 'capsule-without-wheels', modules: [] },
  {
    id: 'strake',
    dryMass: 50,
    inertia: [100, 0, 0, 0, 100, 0, 0, 0, 2],
    modules: [{ kind: 'fin', span: 0.8, chord: 5 }],
    render: { shape: 'box', radius: 0.4, length: 5, color: '#b8bcc4' },
    attachPoints: root(0.8, 5),
  },
  {
    id: 'fin',
    dryMass: 100,
    inertia: [35, 0, 0, 0, 35, 0, 0, 0, 35],
    modules: [{ kind: 'fin', span: 2, chord: 2, steerRange: 15 }],
    render: { shape: 'box', radius: 1, length: 2, color: '#c0522d' },
    attachPoints: root(2, 2),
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
    lamps: redLamps(1.5, 6.5),
    attachPoints: ends(15, 3),
    wall: { radius: 1.5, length: 15 },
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
    // On the box beside the pumps.
    lamps: [{ kind: 'green', position: [1.14, 0.09, 0.88] }],
    attachPoints: [{ id: 'top', position: [0, 0, 2.1], normal: [0, 0, 1], width: 3 }],
    strength: { landingSpeed: 4, pull: 1_000_000, push: 4_000_000, bend: 1_000_000 },
    heatLimit: 1200,
  },
  {
    id: 'interstage',
    dryMass: 500,
    meshId: 'interstage',
    farMeshId: 'interstage-far',
    inertia: [640, 0, 0, 0, 640, 0, 0, 0, 780],
    dragArea: 4,
    modules: [{ kind: 'decoupler', cuts: 'top', push: 8000 }],
    render: { shape: 'cylinder', radius: 1.5, length: 2.5, color: '#b8b8b0' },
    attachPoints: [
      { id: 'top', position: [0, 0, 1.25], normal: [0, 0, 1], width: 1.9 },
      { id: 'bottom', position: [0, 0, -1.25], normal: [0, 0, -1], width: 3 },
    ],
    strength: { landingSpeed: 6, pull: 500_000, push: 1_500_000, bend: 400_000 },
    heatLimit: 700,
  },
  {
    id: 'upper-engine',
    dryMass: 200,
    meshId: 'upper-engine',
    farMeshId: 'upper-engine-far',
    inertia: [110, 0, 0, 0, 110, 0, 0, 0, 40],
    modules: [{
      kind: 'engine', maxThrust: 100_000, isp: 316, thrustSeaLevel: 55_000, ispSeaLevel: 174, position: [0, 0, -1.2], gimbalRange: 4,
      nozzle: { exitZ: -1.2, exitRadius: 0.5 }, lowestThrottle: 0.5, restarts: 3,
    }],
    render: { shape: 'cylinder', radius: 0.95, length: 2.4, color: '#77756f' },
    attachPoints: [
      { id: 'top', position: [0, 0, 1.2], normal: [0, 0, 1], width: 1.9 },
      // The underside of its mounting ring, where an interstage takes hold with the engine hanging inside.
      { id: 'ring', position: [0, 0, 1.05], normal: [0, 0, -1], width: 1.9 },
    ],
    strength: { landingSpeed: 4, pull: 200_000, push: 1_000_000, bend: 300_000 },
    heatLimit: 1400,
  },
  {
    id: 'short-tank',
    dryMass: 350,
    meshId: 'short-tank',
    farMeshId: 'short-tank-far',
    inertia: [340, 0, 0, 0, 340, 0, 0, 0, 310],
    dragArea: 2.8,
    modules: [{ kind: 'tank', capacity: 6400 }],
    render: { shape: 'cylinder', radius: 0.95, length: 2.5, color: '#d8d6cc' },
    lamps: redLamps(0.95, 0.9),
    attachPoints: ends(2.5, 1.9),
    wall: { radius: 0.95, length: 2.5 },
    strength: { landingSpeed: 6, pull: 600_000, push: 1_500_000, bend: 400_000 },
    heatLimit: 600,
  },
  {
    id: 'decoupler-ring',
    dryMass: 100,
    meshId: 'decoupler-ring',
    farMeshId: 'decoupler-ring-far',
    inertia: [45, 0, 0, 0, 45, 0, 0, 0, 90],
    dragArea: 2.8,
    modules: [{ kind: 'decoupler', cuts: 'top', push: 1500 }],
    render: { shape: 'cylinder', radius: 0.95, length: 0.3, color: '#c8a040' },
    attachPoints: ends(0.3, 1.9),
    strength: { landingSpeed: 8, pull: 400_000, push: 1_500_000, bend: 300_000 },
    heatLimit: 800,
  },
  {
    id: 'crew-pod',
    dryMass: 1400,
    meshId: 'crew-pod',
    farMeshId: 'crew-pod-far',
    inertia: [1000, 0, 0, 0, 1000, 0, 0, 0, 450],
    dragArea: 2.8,
    crew: true,
    modules: [{ kind: 'reactionWheel', torque: [3000, 3000, 1500] }],
    render: { shape: 'cone', radius: 0.95, length: 2.9, color: '#3a414c' },
    attachPoints: [
      { id: 'top', position: [0, 0, 1.45], normal: [0, 0, 1], width: 0.8 },
      { id: 'bottom', position: [0, 0, -1.45], normal: [0, 0, -1], width: 1.9 },
    ],
    strength: { landingSpeed: 10, pull: 200_000, push: 800_000, bend: 200_000 },
    heatLimit: 2200,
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
