import type { TerrainTile } from './terrain/messages'
import type { PartDefinition } from './vehicle/parts'

// ---------------------------------------------------------------------------
// Coordinate System
// ---------------------------------------------------------------------------

/** Integer sector grid + float64 local offset. See notes/02-coordinate-system.md */
export interface SectorPosition {
  sector: [ix: number, iy: number, iz: number] // integers
  local: [x: number, y: number, z: number] // 0 ≤ val < SECTOR_SIZE
}

// ---------------------------------------------------------------------------
// Trajectory Curves
// ---------------------------------------------------------------------------

/** Cubic Hermite spline segment. See notes/05-physics-workers.md */
export interface TrajectoryCurve {
  id: string
  parentId: string // curve is relative to this body
  p0: [number, number, number] // position at t0 (parent-relative)
  v0: [number, number, number] // velocity at t0
  t0: number // sim-time start
  p1: [number, number, number] // position at t1
  v1: [number, number, number] // velocity at t1
  t1: number // sim-time end
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Commands routed to the player vehicle worker */
export type VehicleCommand =
  | { type: 'set-throttle'; value: number; simTime: number }
  /** -1 to 1 of the top rate of turn, per axis. */
  | { type: 'set-attitude'; pitch: number; yaw: number; roll: number; simTime: number }
  | { type: 'set-attitude-target'; target: AttitudeTarget; simTime: number }
  | { type: 'stage'; simTime: number }

/** Commands routed to the orbital worker */
export type SimCommand =
  | { type: 'set-warp'; rate: number; simTime: number }
  | { type: 'warp-to'; targetTime: number; simTime: number }

export type Command = VehicleCommand | SimCommand

/**
 * Vehicle-worker-level attitude target. Autopilots emit this; the worker
 * tracks whatever is requested without knowing which autopilot produced it.
 */
export type AttitudeTarget =
  | { kind: 'manual' }
  | { kind: 'damp' }
  | { kind: 'seek-forward'; vector: [number, number, number] }

// ---------------------------------------------------------------------------
// Gravity Sources (sent from bridge to vehicle worker)
// ---------------------------------------------------------------------------

export interface GravitySource {
  gm: number // G * mass
  position: [number, number, number] // absolute position at reference time
  velocity: [number, number, number] // absolute velocity for prediction
}

export interface InlineAtmosphere {
  loadRadiusMultiplier: number
  model: 'exponential'
  surfaceDensity: number
  scaleHeight: number
  maxAltitude: number
}

export interface VehicleResources {
  dryMass: number
  fuelMass: number
  mass: number
}

export interface VehicleAero {
  model: 'simple-drag'
  dragCoefficient: number
  referenceArea: number
  referenceLength?: number
  centerOfPressureBody?: [number, number, number]
}

export interface VehicleEngine {
  maxThrust: number
  /** Specific impulse (s) — sets propellant flow via ṁ = F/(Isp·g₀). */
  isp: number
}

export interface VehicleAttitude {
  momentOfInertia: [number, number, number]
  reactionWheelTorque: [number, number, number]
}

export interface PlannedBurn {
  /** World-space unit vector. */
  direction: [number, number, number]
  /** m/s still to deliver. */
  remaining: number
}

/** Per-stage ΔV readout (upper stages count as payload for the lower ones). */
export interface StageSummary {
  stage: number
  /** Mass at this stage's ignition (this stage + everything above it). */
  wetMass: number
  /** Mass at this stage's burnout (wet minus this stage's own propellant). */
  dryMass: number
  isp: number
  deltaV: number
}

// ---------------------------------------------------------------------------
// Vehicle Worker Messages
// ---------------------------------------------------------------------------

/** Ground that is not a sphere: angles as the renderer draws them, bounds in metres above the radius. */
export type BodyGround = [id: string, rotationPhase: number, axialTilt: number, lowest: number, highest: number]

/** A craft as the vehicle worker starts it. */
export interface VehicleInit {
  id: string
  parentId: string
  position: SectorPosition
  velocity: [number, number, number]
  resources?: VehicleResources
  engine?: VehicleEngine
  attitude?: VehicleAttitude
  aero?: VehicleAero
  /**
   * Optional multi-part tree (authored outside the worker). When present the
   * worker derives mass / CoM / inertia / thrust from it; otherwise it
   * synthesizes a degenerate 1-part structure from resources/engine/attitude.
   */
  parts?: PartInstance[]
  partDefs?: [id: string, def: PartDefinition][]
  /** Ground around it. */
  groundTiles?: TerrainTile[]
}

/** Inbound messages to the vehicle worker; those with an `id` are for that craft alone. */
export type VehicleWorkerInbound =
  | {
      type: 'init'
      vehicles: VehicleInit[]
      bodyCurves: TrajectoryCurve[]
      bodyGMs: [string, number][]  // [id, G*M] pairs (Map not transferable)
      bodySurfaces: [id: string, radius: number, angularVelocity: number, axialTilt: number, atmosphere?: InlineAtmosphere][]
      /** Sphere-of-influence radii; the worker re-picks its reference body from these. */
      bodySois?: [id: string, soiRadius: number | undefined][]
      /** Bodies whose ground is not a sphere. */
      bodyGround?: BodyGround[]
    }
  /** What the air does to the craft while `stage` is its current one, see aero/table.ts. */
  | { type: 'air-table'; id: string; stage: number; table: Float32Array }
  /** `bodyGround` replaces what init said of those bodies to this craft, and forgets their tiles, before `tiles` are held. */
  | { type: 'ground'; id: string; tiles: TerrainTile[]; bodyGround?: BodyGround[] }
  | {
      type: 'advance'
      targetTime: number
      bodyCurves: TrajectoryCurve[]
      /** Planned burns in progress, by craft: the engine cuts once `remaining` m/s is delivered. */
      burns?: Record<string, PlannedBurn>
      /** The craft whose ground the clock waits for; the others may lack theirs. Without it, all are waited for. */
      playerId?: string
    }
  | { type: 'set-warp'; rate: number }
  | { type: 'set-throttle'; id: string; value: number }
  /** -1 to 1 of the top rate of turn, per axis. */
  | { type: 'set-attitude'; id: string; pitch: number; yaw: number; roll: number }
  | { type: 'set-attitude-target'; id: string; target: AttitudeTarget }
  | { type: 'stage'; id: string }

/** Outbound messages from the vehicle worker */
export type VehicleWorkerOutbound =
  | {
      /** One for each advance, with the curves of all craft. */
      type: 'vehicle-trajectories'
      simTime: number
      curves: TrajectoryCurve[]
      /** ΔV (m/s) delivered along each planned burn during this step, by craft. */
      burnDeltaV: Record<string, number>
    }
  | {
      type: 'vehicle-position'
      position: [number, number, number]
      velocity: [number, number, number]
    }
  | {
      /**
       * Structural-sync event: a staging (or later, damage) change resolved in
       * the worker. The outside render mirror deactivates these parts so both
       * copies stay in lockstep without re-shipping the whole tree.
       */
      type: 'vehicle-structure'
      id: string
      jettisoned: string[]
      currentStage: number
      /** What fell away: craft that fly on uncontrolled, each with these of the same parts. */
      debris: { id: string; parts: string[] }[]
      /** Where the craft and its debris are, as each has a new centre of mass. */
      curves: TrajectoryCurve[]
    }
  | { type: 'debris-gone'; ids: string[] }
  | {
      type: 'vehicle-controls'
      id: string
      /** Body the craft is currently flown relative to. */
      parentId: string
      throttle: number
      orientation: [number, number, number, number]
      angularVelocity: [number, number, number]
      attitudeTargetKind: AttitudeTarget['kind']
      surfaceState: 'flying' | 'landed' | 'crashed'
      /** Flying by its engine, but too weakly to leave the ground. */
      heldUp?: boolean
      groundClearance?: number
      reactionWheelTorque?: [number, number, number]
      commandedTorque?: [number, number, number]
      mass?: number
      fuelMass?: number
      maxThrust?: number
      isp?: number
      currentThrust?: number
      aeroForceWorld?: [number, number, number]
      currentStage?: number
      canStage?: boolean
      stages?: StageSummary[]
      centerOfMass?: [number, number, number]
      /** Net thrust force + torque (about the CoM) in the body frame — debug. */
      thrustBody?: [number, number, number]
      torqueBody?: [number, number, number]
      /** Ambient pressure ratio (0 = vacuum, 1 = sea level) — debug. */
      pressureRatio?: number
      /** Pa. */
      dynamicPressure?: number
      mach?: number
      /** Radians between the nose and the way the craft moves through the air. */
      windAngle?: number
      /** Unit vector of the way the craft moves through the air, in the world frame. */
      airDirection?: [number, number, number]
      /** Whether the loads come from the craft's measured shape, not from simple drag. */
      airMeasured?: boolean
      /** Radians each fin is turned by, by part. */
      finAngles?: [instanceId: string, angle: number][]
      /** Radians each firing engine is swung by about the body's X and Y, by part. */
      gimbalAngles?: [instanceId: string, angles: [number, number]][]
      /** Center of pressure (body frame) — debug, for the stability arm. */
      centerOfPressure?: [number, number, number]
      /** Body-frame point the firing stage's engines push at together. */
      centerOfThrust?: [number, number, number]
    }

// ---------------------------------------------------------------------------
// Celestial Bodies (runtime state in the orbital worker)
// ---------------------------------------------------------------------------

export interface CelestialBody {
  id: string
  name: string
  parentId: string | null

  mass: number
  radius: number
  soiRadius?: number

  position: SectorPosition
  velocity: [number, number, number]

  orientation: [number, number, number, number] // quaternion
  angularVelocity: number // rad/s (scalar, spins around own axis)

  atmosphereModel?: string
}

// ---------------------------------------------------------------------------
// Vessels
// ---------------------------------------------------------------------------

export interface PartInstance {
  instanceId: string
  defId: string
  parentInstanceId: string | null
  parentAttachPointId: string | null
  myAttachPointId: string
  localPosition: [number, number, number]
  localRotation: [number, number, number, number]

  fuel?: number
  /** Share (0 to 1, default 1) of what steering asks of it that an engine or fin turns by. Too much wobbles, too little cannot hold. */
  controlLevel?: number
  temperature?: number
  /** It falls away when this stage ends. That of the last parts never does. */
  stage: number
  /** The stage in which its engine lights, if not `stage`. It burns from then on, until it is dry or dropped. */
  lights?: number
  /** Its decoupler pushes when this stage ends. Without it, it has nothing to cut. */
  cuts?: number
  active: boolean
}

export interface VesselPhysics {
  id: string
  parts: PartInstance[]
  position: SectorPosition
  velocity: [number, number, number]
  orientation: [number, number, number, number]
  angularVelocity: [number, number, number]
  currentStage: number
}

// ---------------------------------------------------------------------------
// Worker Messages
// ---------------------------------------------------------------------------

export type OrbitalInbound =
  | {
      type: 'init'
      bodies: {
        id: string; name: string; parentId: string | null
        mass: number; gm: number; radius: number; soiRadius?: number
        position: SectorPosition; velocity: [number, number, number]
      }[]
    }
  | { type: 'advance'; targetTime: number }
  | { type: 'set-warp'; rate: number }

export type WorkerOutbound =
  | { type: 'trajectories'; simTime: number; curves: TrajectoryCurve[] }
  | { type: 'active'; simTime: number; entities: Float64Array }
  | { type: 'event'; event: SimEvent }
  | { type: 'vehicle-position'; id: string; position: SectorPosition }
  | {
      type: 'cube-patch-response'
      gravityVectors: [number, number, number][] // 6 gravity vectors at requested points
    }

export interface SimEvent {
  kind: string
  simTime: number
  entityId: string
  data?: Record<string, unknown>
}
