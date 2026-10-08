import { Group } from 'three'
import { buildStageBody } from './tankBuilder'
import { buildBellNozzle } from './nozzleBuilder'
import { buildCapsule } from './capsuleBuilder'

export const PART_IDS = ['booster', 'upper', 'capsule'] as const

/**
 * Derived from PART_IDS rather than declared alongside it, so the two cannot
 * drift. Annotating PART_IDS as `readonly PartId[]` instead would let the array
 * be a strict subset of the type: a fourth part would typecheck, get no button
 * in the sandbox, and make `?part=<new-id>` fall back to the booster in silence,
 * because both the switcher UI and the runtime id guard read this array. This
 * way adding an id extends the type, which then forces a PartParams field and a
 * PART_SPECS entry before it compiles.
 */
export type PartId = (typeof PART_IDS)[number]

export interface StageParams {
  radius: number
  length: number
  color: string
  ribs: number
}

export interface CapsuleSpecParams {
  radius: number
  length: number
  color: string
}

export interface PartParams {
  booster: StageParams
  upper: StageParams
  capsule: CapsuleSpecParams
}

/**
 * A part's authoring surface: introspectable default params plus a pure
 * builder. Keeping defaults beside build lets the sandbox GUI bind to them and
 * lets a saved params sidecar be replayed.
 */
export interface PartSpec<P extends object> {
  defaults: P
  /**
   * A property with a function type, deliberately not the `build(params: P)`
   * method shorthand: method parameters stay bivariant even under `strict`, so
   * the shorthand would let a spec pair one part's `defaults` with another
   * part's builder and still typecheck. As a property it is contravariant, and
   * `capsule: { defaults: CapsuleSpecParams, build: buildStage }` is rejected.
   */
  build: (params: P) => Group
}

/** A stage: tank body + a bell nozzle mounted at the -Z (aft) end. */
function buildStage(params: StageParams): Group {
  const { radius, length, color, ribs } = params
  const group = new Group()
  group.add(buildStageBody({ radius, length, color, ribs }))
  const nozzle = buildBellNozzle({
    throatRadius: radius * 0.25,
    exitRadius: radius * 0.7,
    length: radius * 1.2,
  })
  nozzle.position.set(0, 0, -length / 2) // throat at the aft face; bell opens further -Z
  group.add(nozzle)
  return group
}

export const PART_SPECS: { [K in PartId]: PartSpec<PartParams[K]> } = {
  booster: {
    defaults: { radius: 2, length: 12, color: '#b8bcc4', ribs: 7 },
    build: buildStage,
  },
  upper: {
    defaults: { radius: 1.6, length: 8, color: '#d8dce4', ribs: 4 },
    build: buildStage,
  },
  capsule: {
    defaults: { radius: 1.6, length: 4, color: '#e8b060' },
    build: buildCapsule,
  },
}
