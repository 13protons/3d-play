/**
 * What a part *is*; `src/data/partCatalog.ts` lists them. A `PartDefinition` is static, shared, and
 * referenced by `PartInstance.defId` (`src/sim/types.ts`); an instance adds tree
 * placement and runtime state. The behaviours a part contributes are its
 * `modules` — this is what mass aggregation, thrust, and staging read.
 *
 * v1 simplifications: a part's `inertia` is about its own origin, which is also
 * taken as its dry center of mass; a tank's propellant is a point mass at that
 * same origin (no ullage).
 */

import type { Mat3, Vec3 } from './mat3'

/** A tank holds propellant; the engines of its section draw from it, see sections.ts. */
export interface TankModule {
  kind: 'tank'
  /** Maximum propellant mass (kg). */
  capacity: number
  /** Resource id for later multi-propellant support; v1 has one unnamed pool. */
  resourceId?: string
}

/** An engine produces thrust along `thrustDirection` (local, default +Z). */
export interface EngineModule {
  kind: 'engine'
  /** Vacuum thrust (N). */
  maxThrust: number
  /** Vacuum specific impulse (s). */
  isp: number
  /**
   * Thrust / Isp at sea level (ambient pressure = surface density). When given,
   * the engine interpolates between these and the vacuum values with ambient
   * pressure; omitted means no atmospheric dependence (constant = vacuum).
   */
  thrustSeaLevel?: number
  ispSeaLevel?: number
  /** Thrust axis in the part's local frame; normalized at skeleton build. */
  thrustDirection?: Vec3
  /** Where the nozzle pushes, from the part's middle (m). The farther from the centre of mass, the better it steers. */
  position?: Vec3
  /** Max gimbal deflection from nominal (degrees). 0/undefined = fixed engine. */
  gimbalRange?: number
  /** How fast it gimbals (degrees per second). */
  gimbalRate?: number
  /** The bell's mouth, in metres along the part's Z and across. Without it, that of the parts made in the sandbox (see nozzle.ts). */
  nozzle?: { exitZ: number; exitRadius: number }
  // shortcut: these two are only recorded, until the throttle and the igniter obey them.
  /** Share of its thrust below which it goes out. */
  lowestThrottle?: number
  /** How often it can be lit again. */
  restarts?: number
}

/** Cuts a joint when its stage ends, and everything on the far side from the crew falls away. */
export interface DecouplerModule {
  kind: 'decoupler'
  /** The attach point whose joint it cuts. */
  cuts: string
  /** How hard it pushes the two sides apart (N·s). */
  push: number
}

/** A reaction wheel contributes attitude-control torque about the vehicle axes. */
export interface ReactionWheelModule {
  kind: 'reactionWheel'
  /** Peak torque per body axis (N·m). */
  torque: Vec3
}

/** A flat fin: `span` along the part's local +X, outwards, `chord` along its +Z, and the part's origin in its middle. */
export interface FinModule {
  kind: 'fin'
  /** Metres. */
  span: number
  chord: number
  /** Degrees it can turn either way to steer. 0/undefined = fixed fin. */
  steerRange?: number
  /** How fast it turns (degrees per second). */
  steerRate?: number
}

/** Degrees per second, for parts that do not say: a big nozzle is slow to swing, a fin quicker. */
export const DEFAULT_GIMBAL_RATE = 15
export const DEFAULT_STEER_RATE = 40

export type PartModule =
  | TankModule
  | EngineModule
  | DecouplerModule
  | ReactionWheelModule
  | FinModule

/** Render hint for the part (ignored by physics; consumed by Vessel.tsx). */
export interface PartRender {
  shape: 'cylinder' | 'box' | 'cone'
  /** Radius (cylinder/cone) or half-width (box), in metres. */
  radius?: number
  /** Length along the part's local +Z, in metres. */
  length?: number
  color?: string
}

/** A small light on the outside of a part: red ones flash so that the craft can be seen, green ones are always on. */
export interface PartLamp {
  kind: 'red' | 'green'
  /** From the part's own origin (m). */
  position: Vec3
}

/** A flat face that another part can be joined to, see joints.ts. */
export interface AttachPoint {
  id: string
  /** Middle of the face, from the part's own (m). */
  position: Vec3
  /** Which way it faces, outwards. */
  normal: Vec3
  /** Metres. Of two that differ, the narrower one sets the strength. */
  width: number
}

/** What breaks the part, or a joint of it. */
export interface PartStrength {
  /** Hardest touchdown (m/s). */
  landingSpeed: number
  /** Newtons along the joint, and newton metres across it. */
  pull: number
  push: number
  bend: number
}

export interface PartDefinition {
  id: string
  /** Structural (dry) mass, kg. */
  dryMass: number
  /** Mesh id used by the renderer. */
  meshId?: string
  /** Simpler mesh for distant views. */
  farMeshId?: string
  /** Inertia tensor about the part's own origin, in its local frame (kg·m²). */
  inertia: Mat3
  /**
   * Drag reference area (m²). Summed across active parts for the vehicle's drag,
   * and area-weighted by position for the center of pressure. Omit for parts
   * that don't meaningfully contribute frontal area.
   */
  dragArea?: number
  modules: PartModule[]
  /** People ride in it, so it is what flies to the end. */
  crew?: true
  render?: PartRender
  lamps?: PartLamp[]
  attachPoints?: AttachPoint[]
  /** Round wall about the part's Z, which takes a face anywhere along it. Joints name it `side`. */
  wall?: { radius: number; length: number }
  // shortcut: these two are only recorded, until parts can break.
  strength?: PartStrength
  /** Kelvin. */
  heatLimit?: number
}
