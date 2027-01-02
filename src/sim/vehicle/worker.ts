/**
 * Vehicle worker — owns vehicle state, runs adaptive integration
 * against gravity interpolated from body trajectory curves.
 *
 * Driven by the bridge via 'advance' messages. No self-scheduling.
 */

import type { AttitudeTarget, BodyGround, PlannedBurn, TrajectoryCurve, VehicleInit, VehicleWorkerInbound } from '../types'
import { fromBodyFixed } from '../terrain/bodyFrame'
import { HeldGround } from '../terrain/contact'
import type { TerrainTile } from '../terrain/messages'
import { toAbsolute } from '../coordinates'
import { dominantBody } from '../referenceBody'
import { evaluateCurve, evaluateCurveVelocity } from '../curves'
import { advanceTo } from '../integrator/adaptive'
import { pointMassDerivatives } from '../integrator/derivatives'
import {
  MAX_MANUAL_ANGULAR_RATE,
  advanceManualHoldTime,
  angularRateSeekTorque,
  angularVelocityDampingTorque,
  forwardDirectionHoldTorque,
  integrateAttitudeOverStep,
  integrateOrientation,
  manualTorqueRampScale,
  REACTION_WHEEL_ANGULAR_RATE,
  quaternionFromBasis,
  rotateOrientationAroundWorldAxis,
  shouldDisableThrottleForWarp,
  shouldEmitAeroForce,
  shouldStabilizeAngularVelocityForWarp,
  type Quaternion,
  type Vec3,
} from './controls'
import { vehicleDerivatives, type VehicleAero, type VehicleEngine, type VehicleResources } from './dynamics'
import { exponentialAtmosphereDensity, type AeroForceOutput } from './aero'
import { fuelBurned, fuelLimitedThrottle } from './thrust'
import { surfaceFrame } from './referenceFrame'
import { VehicleStructure } from './structure'
import { type Mat3, mat3FromQuaternion, mat3MulVec, mat3Transpose, vec3Add, vec3Cross, vec3Dot, vec3Scale, vec3Sub } from './mat3'
import type { VehicleAttitude } from '../types'
import {
  classifySurfaceContact,
  classifySurfaceContactAlongSegment,
  crashIfSkidding,
  restingContactState,
  rotateAroundAxis,
  rotatingSurfaceState,
  surfaceResponse,
  type SurfaceContact,
} from './surfaceContact'
import {
  type Footing,
  type GroundState,
  type Relief,
  forgetFarGround,
  fromGroundState,
  meetGround,
  seeFooting,
  standingState,
  startFooting,
  toGroundState,
  tooFast,
  wreckBelowGround,
} from './terrainContact'

let bodyGMs = new Map<string, number>()
type BodySurface = {
  radius: number
  angularVelocity: number
  rotationAxis: Vec3
  atmosphere?: {
    loadRadiusMultiplier: number
    model: 'exponential'
    surfaceDensity: number
    scaleHeight: number
    maxAltitude: number
  }
}

let bodySurfaces = new Map<string, BodySurface>()
/**
 * Body radii keyed by id, for the gravity model's interior (shell-theorem) field.
 * Derived from bodySurfaces at init so the per-step derivative build stays allocation-light.
 */
let bodyRadii = new Map<string, number>()
let bodySois: [string, number | undefined][] = []
let warpRate = 1

interface Craft {
  id: string
  parentId: string
  stateVec: Float64Array
  /** Its own, as it flies in slices that another craft does not need. */
  simTime: number
  resources: VehicleResources | undefined
  engine: VehicleEngine | undefined
  attitude: VehicleAttitude | undefined
  aero: VehicleAero | undefined
  /** What the air does to the craft in each stage, once measured. Until then `aero` and the parts' drag areas serve. */
  airTables: Map<number, Float32Array>
  /**
   * The structural model when the craft has propulsion. Source of truth for mass,
   * CoM, inertia, fuel, and net thrust. For legacy single-body scenarios it's the
   * synthesized 1-part structure (numerically identical to the old model); for an
   * authored tree it carries the real geometry. Null only for unpowered craft.
   */
  structure: VehicleStructure | null
  /** Per-step thrust + inertia derived from the structure, shared with attitude. */
  thrustForceBody: Vec3
  thrustTorqueBody: Vec3
  inertiaTensorStep: Mat3 | undefined
  inertiaInverseStep: Mat3 | null | undefined
  /** Ambient pressure ratio (0 = vacuum, 1 = sea level) from the last advance. */
  lastPressureRatio: number
  /** Body-frame CoM from the last advance — for the aero (CoP−CoM) torque arm. */
  lastCenterOfMass: Vec3
  throttle: number
  orientation: Quaternion
  angularVelocity: Vec3
  /** What the pilot asks for, -1 to 1 of the top rate of turn per axis. */
  steering: Vec3
  /** Per-axis continuous hold time for manual input, driving the torque ramp. */
  manualHoldTime: Vec3
  /** Last reaction-wheel torque actually commanded — published for diagnostics. */
  commandedTorque: Vec3
  attitudeTarget: AttitudeTarget
  /** Where 'damp' keeps the nose, once the craft has nearly stopped turning. */
  heldForward: Vec3 | null
  surfaceContact: SurfaceContact
  landedAt: number
  /**
   * Ground of the bodies that have relief; the others are smooth spheres. Its own, as only ground
   * near the craft is held.
   */
  reliefs: Map<string, Relief>
  /** What the craft stands on, on a body with relief: parked, or under too little power to lift off. */
  footing: Footing | null
  /** Sim time at which a craft that has landed stands square to its ground. */
  squareAt: number
  /** Whether the ground stopped a craft under power in the last step. */
  heldUp: boolean
  /** What the air did in the last step; null on the ground. */
  airLoads: AeroForceOutput | null
  /** The craft it fell off, if it is a dropped piece. It shares that one's ground. */
  droppedFrom: Craft | null
  /** Metres between its base and the ground while it stands on a piece that it dropped there. */
  perch: number
}

const crafts = new Map<string, Craft>()

const MOST_DEBRIS = 4
/** Metres. Enough to watch a stage come down on the map. */
const DEBRIS_RANGE = 200_000
let dropped = 0

const clearanceOf = (craft: Craft) => (craft.structure?.groundClearance() ?? 0) + craft.perch

/** rad/s */
const NEARLY_STILL = 0.05

const LANDING_SPEED_THRESHOLD = 10
/** Seconds a craft takes to stand square to its ground after touchdown. */
const SQUARE_UP_SECONDS = 1

/**
 * Longest stretch flown in one go. The ground check follows a straight line across each
 * stretch, and a line across a long arc of a low orbit cuts through the planet.
 */
const MAX_SLICE_SECONDS = 10
/** The same while the air can turn the craft: a twist of the air held for longer feeds its swing instead of damping it. */
const MAX_TURNING_SLICE_SECONDS = 1 / 60

function emitControls(craft: Craft): void {
  postMessage({
    type: 'vehicle-controls',
    id: craft.id,
    parentId: craft.parentId,
    throttle: craft.throttle,
    orientation: craft.orientation,
    angularVelocity: craft.angularVelocity,
    attitudeTargetKind: craft.attitudeTarget.kind,
    surfaceState: craft.surfaceContact.type,
    heldUp: craft.heldUp,
    groundClearance: craft.structure && clearanceOf(craft),
    reactionWheelTorque: craft.attitude?.reactionWheelTorque,
    commandedTorque: craft.commandedTorque,
    mass: craft.resources?.mass,
    fuelMass: craft.resources?.fuelMass,
    maxThrust: craft.structure ? craft.structure.totalMaxThrust(craft.lastPressureRatio) : craft.engine?.maxThrust,
    isp: craft.structure ? craft.structure.isp(craft.lastPressureRatio) : craft.engine?.isp,
    currentThrust: craft.structure
      ? craft.structure.stageFuel() > 0
        ? craft.structure.totalMaxThrust(craft.lastPressureRatio) * craft.throttle
        : 0
      : undefined,
    aeroForceWorld: craft.airLoads && shouldEmitAeroForce(craft.airLoads.forceWorld) ? craft.airLoads.forceWorld : undefined,
    ...(craft.airLoads && craft.airLoads.diagnostics.density > 0 && airReadings(craft, craft.airLoads)),
    finAngles: craft.structure?.turnedFins.map((angle, i): [string, number] => [craft.structure!.fins[i].instanceId, angle]),
    gimbalAngles: craft.structure?.swungEngines,
    currentStage: craft.structure?.currentStage,
    canStage: craft.structure?.canStage() && craft.surfaceContact.type !== 'crashed',
    stages: craft.structure?.stageSummaries(),
    // Body-frame CoM so the renderer can pivot the craft about it (it shifts as
    // fuel burns and jumps on staging). The tracked trajectory point is the CoM.
    centerOfMass: craft.structure ? craft.structure.aggregate().centerOfMass : undefined,
    thrustBody: craft.structure ? craft.thrustForceBody : undefined,
    torqueBody: craft.structure ? craft.thrustTorqueBody : undefined,
    pressureRatio: craft.structure ? craft.lastPressureRatio : undefined,
    centerOfPressure: centerOfPressure(craft),
    centerOfThrust: craft.structure?.centerOfThrust,
  })
}

function airReadings({ orientation }: Craft, { diagnostics: { dynamicPressure, mach, speed, relativeAirVelocityWorld, model } }: AeroForceOutput) {
  const nose = mat3MulVec(mat3FromQuaternion(orientation), [0, 0, 1])
  return {
    dynamicPressure,
    mach,
    windAngle: speed > 0 ? Math.acos(Math.max(-1, Math.min(1, vec3Dot(nose, relativeAirVelocityWorld) / speed))) : 0,
    airDirection: speed > 0 ? vec3Scale(relativeAirVelocityWorld, 1 / speed) : undefined,
    airMeasured: model === 'measured',
  }
}

/** Where along the craft the air pushes it aside, for the debug overlay. */
function centerOfPressure(craft: Craft): Vec3 | undefined {
  if (!craft.structure || !craft.airLoads) return undefined
  const toBody = mat3Transpose(mat3FromQuaternion(craft.orientation))
  const [x, y, z] = mat3MulVec(toBody, craft.airLoads.forceWorld)
  const [turnX, turnY] = mat3MulVec(toBody, craft.airLoads.torqueWorld)
  const aside = x * x + y * y
  // Flying straight into the wind, nothing pushes aside.
  if (aside < 1e-4 * z * z || aside === 0) return undefined
  return [0, 0, craft.lastCenterOfMass[2] + (turnY * x - turnX * y) / aside]
}

function curveSince({ id, stateVec, simTime }: Craft, prevTime: number, prevState: Float64Array): TrajectoryCurve {
  return {
    id,
    parentId: '',
    p0: [prevState[0], prevState[1], prevState[2]],
    v0: [prevState[3], prevState[4], prevState[5]],
    t0: prevTime,
    p1: [stateVec[0], stateVec[1], stateVec[2]],
    v1: [stateVec[3], stateVec[4], stateVec[5]],
    t1: simTime,
  }
}

function createCraft(init: VehicleInit, bodyCurves: TrajectoryCurve[], bodyGround: BodyGround[]): Craft {
  const absPos = toAbsolute(init.position)
  const craft: Craft = {
    id: init.id,
    parentId: init.parentId,
    stateVec: new Float64Array([
      absPos[0], absPos[1], absPos[2],
      init.velocity[0], init.velocity[1], init.velocity[2],
    ]),
    simTime: 0,
    resources: init.resources,
    engine: init.engine,
    attitude: init.attitude,
    aero: init.aero,
    airTables: new Map(),
    structure: null,
    thrustForceBody: [0, 0, 0],
    thrustTorqueBody: [0, 0, 0],
    inertiaTensorStep: undefined,
    inertiaInverseStep: undefined,
    lastPressureRatio: 0,
    lastCenterOfMass: [0, 0, 0],
    throttle: 0,
    orientation: [0, 0, 0, 1],
    angularVelocity: [0, 0, 0],
    steering: [0, 0, 0],
    manualHoldTime: [0, 0, 0],
    commandedTorque: [0, 0, 0],
    attitudeTarget: { kind: 'manual' },
    heldForward: null,
    surfaceContact: { type: 'flying' },
    landedAt: 0,
    reliefs: new Map(),
    footing: null,
    squareAt: 0,
    heldUp: false,
    airLoads: null,
    droppedFrom: null,
    perch: 0,
  }

  // Build the structural model. An authored part tree wins; otherwise, a
  // powered craft gets a degenerate 1-part structure that reproduces the
  // single-body numbers exactly. Unpowered craft (no engine) have none.
  if (init.parts && init.parts.length > 0 && init.partDefs) {
    craft.structure = new VehicleStructure(init.parts, new Map(init.partDefs))
  } else if (craft.resources && craft.engine) {
    craft.structure = VehicleStructure.singleBody({
      dryMass: craft.resources.dryMass,
      fuelMass: craft.resources.fuelMass,
      maxThrust: craft.engine.maxThrust,
      isp: craft.engine.isp,
      reactionWheelTorque: craft.attitude?.reactionWheelTorque,
    })
  }
  // A multi-part craft without an authored attitude derives its controller
  // limits from geometry (diagonal of the inertia tensor + summed wheels).
  if (craft.structure && !craft.attitude) {
    const agg = craft.structure.aggregate()
    if (agg.inertiaInverse) {
      craft.attitude = {
        momentOfInertia: [agg.inertia[0], agg.inertia[4], agg.inertia[8]],
        reactionWheelTorque: craft.structure.reactionWheelTorque,
      }
    }
  }
  setBodyGround(craft, bodyGround)
  holdGround(craft, init.groundTiles ?? [])

  const parentCurve = bodyCurves.find((curve) => curve.id === craft.parentId)
  const parentSurface = bodySurfaces.get(craft.parentId)
  if (parentCurve && parentSurface) {
    const parentPosition = evaluateCurve(parentCurve, craft.simTime)
    const parentVelocity = evaluateCurveVelocity(parentCurve, craft.simTime)
    const relativePosition: Vec3 = [
      craft.stateVec[0] - parentPosition[0],
      craft.stateVec[1] - parentPosition[1],
      craft.stateVec[2] - parentPosition[2],
    ]
    const relativeVelocity: Vec3 = [
      craft.stateVec[3] - parentVelocity[0],
      craft.stateVec[4] - parentVelocity[1],
      craft.stateVec[5] - parentVelocity[2],
    ]
    // Stand the vehicle up: forward (+Z) radial-out, pitch (+X) along East,
    // yaw (+Y) along North — so the controls map to compass directions.
    const launchFrame = surfaceFrame(relativePosition, parentSurface.rotationAxis)
    if (launchFrame) {
      craft.orientation = quaternionFromBasis(launchFrame.east, launchFrame.north, launchFrame.up)
    }
    // Rest the craft on its base, not its tracked CoM: the contact sphere is the
    // body radius plus the vehicle's ground clearance (CoM-to-base height).
    const contactRadius = parentSurface.radius + (clearanceOf(craft))
    const relief = craft.reliefs.get(craft.parentId)
    if (relief) {
      const start = toGroundState(relief, relativePosition, relativeVelocity, craft.simTime)
      craft.footing = startFooting(relief, start, clearanceOf(craft), LANDING_SPEED_THRESHOLD)
      if (craft.footing) {
        const type = tooFast(start.velocity, craft.footing.normal, LANDING_SPEED_THRESHOLD) ? 'crashed' : 'landed'
        craft.surfaceContact = { type, surfaceNormal: fromBodyFixed(craft.footing.normal, relief.spin, craft.simTime) }
        standOnGround(craft, relief, craft.footing, parentPosition, parentVelocity)
        if (type === 'landed') squareUp(craft, relief, craft.footing, 1)
      }
    } else {
      craft.surfaceContact = classifySurfaceContact({
        relativePosition,
        relativeVelocity,
        parentRadius: contactRadius,
        landingSpeedThreshold: LANDING_SPEED_THRESHOLD,
      })
    }
    if (!relief && craft.surfaceContact.type !== 'flying') {
      const landed = rotatingSurfaceState({
        landedAt: craft.landedAt,
        simTime: craft.simTime,
        initialSurfaceNormal: craft.surfaceContact.surfaceNormal,
        parentPosition,
        parentVelocity,
        parentRadius: contactRadius,
        parentAngularVelocity: parentSurface.angularVelocity,
        parentRotationAxis: parentSurface.rotationAxis,
      })
      craft.stateVec.set([...landed.position, ...landed.velocity])
    }
  }
  return craft
}

onmessage = (e: MessageEvent<VehicleWorkerInbound>) => {
  const msg = e.data

  if (msg.type === 'init') {
    bodyGMs = new Map(msg.bodyGMs)
    bodySurfaces = new Map(msg.bodySurfaces.map(([id, radius, angularVelocity, axialTilt, atmosphere]) => [
      id,
      { radius, angularVelocity, rotationAxis: rotationAxisFromAxialTilt(axialTilt), atmosphere },
    ]))
    bodyRadii = new Map(msg.bodySurfaces.map(([id, radius]) => [id, radius]))
    bodySois = msg.bodySois ?? []
    warpRate = 1
    crafts.clear()
    dropped = 0
    for (const vehicle of msg.vehicles) crafts.set(vehicle.id, createCraft(vehicle, msg.bodyCurves, msg.bodyGround ?? []))
    postMessage({
      type: 'vehicle-trajectories',
      simTime: 0,
      curves: [...crafts.values()].map((craft) => curveSince(craft, 0, craft.stateVec)),
      burnDeltaV: {},
    })
    crafts.forEach(emitControls)
  }

  if (msg.type === 'set-warp') {
    warpRate = msg.rate
    for (const craft of crafts.values()) {
      if (craft.droppedFrom) continue
      let changedControls = false
      if (shouldStabilizeAngularVelocityForWarp(msg.rate)) {
        craft.angularVelocity = [0, 0, 0]
        craft.steering = [0, 0, 0]
        craft.manualHoldTime = [0, 0, 0]
        craft.attitudeTarget = { kind: 'manual' }
        changedControls = true
      }
      if (shouldDisableThrottleForWarp(msg.rate)) {
        craft.throttle = 0
        changedControls = true
      }
      if (changedControls) emitControls(craft)
    }
  }

  if (msg.type === 'advance') {
    const moved = [...crafts.values()].filter((craft) => craft.simTime < msg.targetTime)
    const burnDeltaV: Record<string, number> = {}
    const flown = [...crafts.values()].map((craft) => {
      const { curve, delivered } = advanceCraft(craft, msg)
      if (delivered !== undefined) burnDeltaV[craft.id] = delivered
      return curve
    })
    forgetDebris()
    const curves = flown.filter(({ id }) => crafts.has(id))
    // All in one message, as its arrival tells the bridge that the advance is done.
    postMessage({ type: 'vehicle-trajectories', simTime: msg.targetTime, curves, burnDeltaV })
    moved.filter(({ id }) => crafts.has(id)).forEach(emitControls)
  }

  const craft = 'id' in msg && crafts.get(msg.id)
  if (!craft) return

  if (msg.type === 'air-table') craft.airTables.set(msg.stage, msg.table)

  if (msg.type === 'ground') {
    setBodyGround(craft, msg.bodyGround ?? [])
    holdGround(craft, msg.tiles)
  }

  if (msg.type === 'set-throttle') {
    craft.throttle = Math.max(0, Math.min(1, msg.value))
    emitControls(craft)
  }

  if (msg.type === 'set-attitude') {
    craft.steering = [msg.pitch, msg.yaw, msg.roll].map((part) => Math.max(-1, Math.min(1, part))) as Vec3
    emitControls(craft)
  }

  if (msg.type === 'set-attitude-target') {
    // High-frequency from the autopilot — don't re-emit controls here.
    // The next `advance` will broadcast updated state.
    craft.attitudeTarget = msg.target
  }

  if (msg.type === 'stage') stage(craft)
}

/** Straight, and a second long: a frame may be drawn past its end before the next advance, and a curve without length would stand still while the planet moves on. */
const curveUpToNow = (craft: Craft) =>
  curveSince(craft, craft.simTime - 1, craft.stateVec.map((value, i) => i < 3 ? value - craft.stateVec[i + 3] : value))

/** Ends the current stage. What falls away flies on as craft of its own, pushed off by the decouplers. */
function stage(craft: Craft): void {
  const { structure } = craft
  if (!structure || craft.surfaceContact.type === 'crashed') return
  const push = structure.separationPush()
  const before = structure.currentStage
  const pieces = structure.leavingPieces()
  const whole = { ...craft, stateVec: new Float64Array(craft.stateVec), centerOfMass: structure.aggregate().centerOfMass }
  const base = whole.centerOfMass[2] - clearanceOf(craft)
  const jettisoned = structure.stage()
  // One that only lights an engine drops nothing.
  if (structure.currentStage === before) return

  // Each goes on from where its own centre of mass is now, as fast as that moves.
  const part = (piece: Craft, built: VehicleStructure, impulse: number) => {
    const { mass, centerOfMass } = built.aggregate()
    const toWorld = mat3FromQuaternion(whole.orientation)
    const arm = vec3Sub(centerOfMass, whole.centerOfMass)
    const flying = craft.surfaceContact.type === 'flying' && !craft.heldUp
    // shortcut: along the nose, turn it with the decoupler once parts can come off sideways.
    const kick = vec3Add(vec3Cross(whole.angularVelocity, arm), [0, 0, flying ? impulse / mass : 0])
    const [position, velocity] = [mat3MulVec(toWorld, arm), mat3MulVec(toWorld, kick)]
    piece.stateVec = whole.stateVec.map((value, i) => value + (i < 3 ? position[i] : velocity[i - 3]))
    piece.resources = { dryMass: mass - built.totalFuel(), fuelMass: built.totalFuel(), mass }
    // shortcut: on the ground every piece goes on standing straight above the craft's one contact point, give each its own once stages can hang at the side.
    piece.perch = flying ? 0 : Math.max(0, centerOfMass[2] - base - built.groundClearance())
  }
  // Away from the rest: what was on the nose goes ahead.
  const restAt = structure.aggregate().centerOfMass[2]
  const pushes = pieces.map((built) => (built.aggregate().centerOfMass[2] > restAt ? push : -push) / pieces.length)
  if (jettisoned.length) part(craft, structure, -pushes.reduce((sum, one) => sum + one, 0))
  const debris = pieces.map((built, i) => {
    const { inertia } = built.aggregate()
    const piece: Craft = {
      ...whole,
      id: `${craft.id}:dropped-${++dropped}`,
      structure: built,
      engine: undefined,
      attitude: { momentOfInertia: [inertia[0], inertia[4], inertia[8]], reactionWheelTorque: [0, 0, 0] },
      airTables: new Map(),
      throttle: 0,
      steering: [0, 0, 0],
      attitudeTarget: { kind: 'manual' },
      heldForward: null,
      airLoads: null,
      droppedFrom: craft,
    }
    part(piece, built, pushes[i])
    crafts.set(piece.id, piece)
    return piece
  })
  postMessage({
    type: 'vehicle-structure',
    id: craft.id,
    jettisoned,
    currentStage: structure.currentStage,
    debris: debris.map(({ id, structure: built }) => ({ id, parts: built!.activeParts })),
    curves: [craft, ...debris].map(curveUpToNow),
  })
  for (const moved of [craft, ...debris]) emitControls(moved)
}

/** Lets go of pieces that hit the ground too hard or are out of sight, then of the farthest. */
function forgetDebris(): void {
  const away = ({ stateVec: [x, y, z], droppedFrom }: Craft) => Math.hypot(x - droppedFrom!.stateVec[0], y - droppedFrom!.stateVec[1], z - droppedFrom!.stateVec[2])
  const debris = [...crafts.values()].filter((craft) => craft.droppedFrom).sort((a, b) => away(a) - away(b))
  const gone = debris.filter((piece, i) => i >= MOST_DEBRIS || piece.surfaceContact.type === 'crashed' || away(piece) > DEBRIS_RANGE).map(({ id }) => id)
  for (const id of gone) crafts.delete(id)
  if (gone.length) postMessage({ type: 'debris-gone', ids: gone })
}

/** Flies one craft to the time asked for. `delivered` is the planned burn's ΔV, if any. */
function advanceCraft(craft: Craft, msg: Extract<VehicleWorkerInbound, { type: 'advance' }>): { curve: TrajectoryCurve; delivered?: number } {
  const { targetTime } = msg
  const burn = msg.burns?.[craft.id]
  if (targetTime <= craft.simTime) return { curve: curveSince(craft, craft.simTime, craft.stateVec) }

  for (const relief of craft.reliefs.values()) relief.mayLack = msg.playerId !== undefined && craft.id !== msg.playerId
  const startTime = craft.simTime
  const startState = new Float64Array(craft.stateVec)
  const turns = craft.structure && !shouldStabilizeAngularVelocityForWarp(warpRate) && (craft.airTables.has(craft.structure.currentStage) || craft.structure.fins.length > 0)
  const length = turns ? MAX_TURNING_SLICE_SECONDS : MAX_SLICE_SECONDS
  // A frame of just about one slice is one: the sliver left over would fly without air.
  const slices = Math.max(1, Math.ceil((targetTime - startTime) / length - 1e-6))
  let delivered: number | undefined
  for (let i = 1; i <= slices; i++) {
    const sliceEnd = i === slices ? targetTime : startTime + i * length
    const more = advanceSlice(craft, msg.bodyCurves, sliceEnd, burn && { ...burn, remaining: burn.remaining - (delivered ?? 0) })
    if (more !== undefined) delivered = (delivered ?? 0) + more
  }
  const relief = craft.reliefs.get(craft.parentId)
  const parentCurve = msg.bodyCurves.find((curve) => curve.id === craft.parentId)
  if (parentCurve && (craft.surfaceContact.type !== 'flying' || craft.heldUp)) startState.set(groundBefore(craft, parentCurve, startTime))
  if (relief && parentCurve && !craft.droppedFrom) forgetFarGround(relief, groundState(relief, craft.stateVec, parentCurve, craft.simTime).position)
  return { curve: curveSince(craft, startTime, startState), delivered }
}

/** Fly (or sit on the ground) until `targetTime`. Returns the planned burn's delivered ΔV, if any. */
function advanceSlice(
  craft: Craft,
  bodyCurves: TrajectoryCurve[],
  targetTime: number,
  burn?: PlannedBurn,
): number | undefined {
  const { stateVec } = craft
  const prevTime = craft.simTime
  const prevState = new Float64Array(stateVec)
  const elapsedSeconds = targetTime - craft.simTime
  craft.manualHoldTime = advanceManualHoldTime(craft.manualHoldTime, craft.steering, elapsedSeconds)
  craft.airLoads = null
  craft.heldUp = false
  if (craft.attitudeTarget.kind !== 'damp' || craft.steering[0] || craft.steering[1] || craft.surfaceContact.type !== 'flying') craft.heldForward = null
  else if (!craft.heldForward && Math.hypot(craft.angularVelocity[0], craft.angularVelocity[1]) < NEARLY_STILL) craft.heldForward = mat3MulVec(mat3FromQuaternion(craft.orientation), [0, 0, 1])

  if (craft.surfaceContact.type === 'flying') {
    const position: Vec3 = [stateVec[0], stateVec[1], stateVec[2]]
    craft.parentId = dominantBody(
      position,
      bodySois.flatMap(([id, soiRadius]) => {
        const curve = bodyCurves.find((c) => c.id === id)
        return curve ? [{ id, position: evaluateCurve(curve, craft.simTime), soiRadius }] : []
      }),
      craft.parentId,
    )
  }

  // Aggregate the structure for this step: mass / CoM / inertia all follow the
  // current fuel. Propellant limits thrust — full throttle while fuel lasts,
  // scaled down on the step that empties the tank, zero when dry. Net thrust
  // (force + torque about the CoM) and the inertia tensor are stashed for the
  // derivative and the attitude integrator below.
  const parentCurve = bodyCurves.find((curve) => curve.id === craft.parentId)
  const parentSurface = bodySurfaces.get(craft.parentId)
  const relief = craft.reliefs.get(craft.parentId)

  // Ambient pressure ratio (0 = vacuum, 1 = sea level) for atmospheric engine
  // performance. For an isothermal exponential atmosphere pressure tracks
  // density, so the ratio is just density / surface density at this altitude.
  let pressureRatio = 0
  if (parentCurve && parentSurface?.atmosphere) {
    const parentPosition = evaluateCurve(parentCurve, craft.simTime)
    const altitude = Math.hypot(
      stateVec[0] - parentPosition[0],
      stateVec[1] - parentPosition[1],
      stateVec[2] - parentPosition[2],
    ) - parentSurface.radius
    const density = exponentialAtmosphereDensity(parentSurface.atmosphere, altitude)
    pressureRatio = Math.min(1, Math.max(0, density / parentSurface.atmosphere.surfaceDensity))
  }
  craft.lastPressureRatio = pressureRatio

  let effectiveThrottle = craft.throttle
  let burnDeltaV: number | undefined
  craft.thrustForceBody = [0, 0, 0]
  craft.thrustTorqueBody = [0, 0, 0]
  craft.inertiaTensorStep = undefined
  craft.inertiaInverseStep = undefined
  const desired = craft.attitude
    ? desiredControlTorque(craft, craft.orientation, craft.angularVelocity, [Infinity, Infinity, Infinity])
    : ([0, 0, 0] as Vec3)
  if (craft.structure) {
    const agg = craft.structure.aggregate()
    craft.lastCenterOfMass = agg.centerOfMass
    if (craft.resources) craft.resources = { dryMass: craft.resources.dryMass, fuelMass: craft.structure.totalFuel(), mass: agg.mass }
    effectiveThrottle = fuelLimitedThrottle({
      maxThrust: craft.structure.totalMaxThrust(pressureRatio),
      isp: craft.structure.isp(pressureRatio),
      throttle: craft.throttle,
      fuelMass: craft.structure.stageFuel(),
      elapsedSeconds,
    })
    // Use the geometric tensor only when it inverts (a real multi-part craft).
    // The synthesized single-body case stays on the authored diagonal MoI.
    if (agg.inertiaInverse) {
      craft.inertiaTensorStep = agg.inertia
      craft.inertiaInverseStep = agg.inertiaInverse
      if (craft.attitude) craft.attitude.momentOfInertia = [agg.inertia[0], agg.inertia[4], agg.inertia[8]]
    }

    // Gimbaled thrust: point the engines toward the controller's desired
    // steering torque; the deflected thrust imparts a torque from each engine's
    // mount point, and the integrator + reaction wheels take it from there. The
    // deflection range is the only limit; a centered engine has no moment arm,
    // so the solve yields no deflection and the craft just steers with wheels.
    const { gx, gy } = craft.structure.solveGimbal(agg.centerOfMass, effectiveThrottle, desired[0], desired[1], pressureRatio)
    craft.structure.moveGimbals(gx, gy, elapsedSeconds)
    const thrust = craft.structure.netThrustBodyGimbaled(effectiveThrottle, agg.centerOfMass, pressureRatio)
    craft.thrustForceBody = thrust.force
    craft.thrustTorqueBody = thrust.torque

    // Planned burn: shorten the last step's thrust so the burn ends on the
    // exact ΔV instead of overshooting by up to a frame, then cut the engine.
    if (burn && effectiveThrottle > 0) {
      const force = mat3MulVec(mat3FromQuaternion(craft.orientation), craft.thrustForceBody)
      const [dx, dy, dz] = burn.direction
      burnDeltaV = ((force[0] * dx + force[1] * dy + force[2] * dz) / agg.mass) * elapsedSeconds
      if (burnDeltaV > 0 && burnDeltaV >= burn.remaining) {
        const scale = burn.remaining / burnDeltaV
        craft.thrustForceBody = [craft.thrustForceBody[0] * scale, craft.thrustForceBody[1] * scale, craft.thrustForceBody[2] * scale]
        craft.thrustTorqueBody = [craft.thrustTorqueBody[0] * scale, craft.thrustTorqueBody[1] * scale, craft.thrustTorqueBody[2] * scale]
        effectiveThrottle *= scale
        burnDeltaV = burn.remaining
        craft.throttle = 0
      }
    }
  }

  // Under power = actually producing thrust force this step (engine + fuel + throttle). This,
  // not a TWR or thrust-direction test, is what takes the craft out of the parked "landed"
  // state: throttle up and you're a dynamic body; gravity (and, later, the collision solver)
  // decide whether you really leave the ground.
  const thrustProducing = craft.structure
    ? Math.hypot(craft.thrustForceBody[0], craft.thrustForceBody[1], craft.thrustForceBody[2]) > 0
    : effectiveThrottle > 0 && craft.engine != null && (craft.resources?.fuelMass ?? 0) > 0

  if (craft.surfaceContact.type !== 'flying' && parentCurve && parentSurface) {
    if (craft.surfaceContact.type === 'landed' && thrustProducing) {
      // Producing thrust → leave the parked state; fall through to full integration below.
      // Whether it actually rises is decided by the physics, not here.
      craft.surfaceContact = { type: 'flying' }
    } else if (relief && craft.footing) {
      craft.simTime = targetTime
      // shortcut: a craft that came down on coarse ground stays at that height, place it anew when more than wrecks need it
      if (craft.footing.unseen) craft.footing = seeFooting(relief, craft.footing, clearanceOf(craft))
      standOnGround(craft, relief, craft.footing, evaluateCurve(parentCurve, craft.simTime), evaluateCurveVelocity(parentCurve, craft.simTime))
      craft.orientation = rotateOrientationAroundWorldAxis(
        craft.orientation,
        parentSurface.rotationAxis,
        parentSurface.angularVelocity * elapsedSeconds,
      )
      // Only the ground turns a craft that stands on it, never its controls, so this goes on under warp too.
      craft.angularVelocity = [0, 0, 0]
      craft.commandedTorque = [0, 0, 0]
      if (craft.surfaceContact.type === 'landed' && prevTime < craft.squareAt) {
        squareUp(craft, relief, craft.footing, elapsedSeconds / (craft.squareAt - prevTime))
      }
      return undefined
    } else {
      // Parked at rest (engine quiet, or crashed): pin to the rotating surface and co-rotate.
      const parentPosition = evaluateCurve(parentCurve, targetTime)
      const parentVelocity = evaluateCurveVelocity(parentCurve, targetTime)
      const landed = rotatingSurfaceState({
        landedAt: craft.landedAt,
        simTime: targetTime,
        initialSurfaceNormal: craft.surfaceContact.surfaceNormal,
        parentPosition,
        parentVelocity,
        parentRadius: parentSurface.radius + (clearanceOf(craft)),
        parentAngularVelocity: parentSurface.angularVelocity,
        parentRotationAxis: parentSurface.rotationAxis,
      })
      stateVec.set([...landed.position, ...landed.velocity])
      advanceAttitude(craft, elapsedSeconds, craft.thrustTorqueBody, craft.inertiaTensorStep, craft.inertiaInverseStep)
      // Co-rotate with the parent so a landed vehicle's orientation tracks
      // the surface it's glued to instead of drifting in inertial space.
      craft.orientation = rotateOrientationAroundWorldAxis(
        craft.orientation,
        parentSurface.rotationAxis,
        parentSurface.angularVelocity * elapsedSeconds,
      )
      craft.simTime = targetTime
      return undefined
    }
  }

  // Drag reference area follows the active parts (so it shrinks on staging
  // instead of flying the whole rocket's frontal area on a bare capsule).
  const stepAero = craft.aero && craft.structure && craft.structure.dragArea > 0
    ? { ...craft.aero, referenceArea: craft.structure.dragArea }
    : craft.aero

  // The fins do what the engines leave. Nothing steers under warp.
  const finTorque = shouldStabilizeAngularVelocityForWarp(warpRate) || !craft.attitude
    ? [0, 0, 0] as Vec3
    : vec3Sub(desired, craft.thrustTorqueBody)

  const deriv = vehicleDerivatives({
    gravity: pointMassDerivatives(bodyCurves, bodyGMs, bodyRadii),
    parentId: craft.parentId,
    bodyCurves,
    bodySurfaces,
    resources: craft.resources,
    engine: craft.engine,
    aero: stepAero,
    air: craft.structure ? {
      table: craft.airTables.get(craft.structure.currentStage),
      centerOfMass: craft.lastCenterOfMass,
      centerOfPressure: craft.structure.dragArea > 0 ? craft.structure.centerOfPressure : craft.lastCenterOfMass,
      fins: craft.structure.fins,
      finAngles: craft.structure.turnedFins,
      wanted: finTorque,
    } : undefined,
    orientation: craft.orientation,
    angularVelocity: craft.angularVelocity,
    throttle: effectiveThrottle,
    simTime: craft.simTime,
    onAeroForce: (loads) => {
      craft.airLoads = loads
    },
    // Spine path: net thrust force + current mass from the structure.
    thrustBodyForce: craft.structure ? craft.thrustForceBody : undefined,
    thrustMass: craft.structure ? craft.resources?.mass : undefined,
  })

  advanceTo(stateVec, craft.simTime, targetTime, deriv, 1e-10)
  // Set by onAeroForce, which the compiler does not see.
  craft.structure?.moveFins((craft.airLoads as AeroForceOutput | null)?.finTargets ?? [], elapsedSeconds)
  advanceAttitude(craft, elapsedSeconds, vec3Add(craft.thrustTorqueBody, aeroTorqueBody(craft)), craft.inertiaTensorStep, craft.inertiaInverseStep)
  // Burn the propellant this step consumed and drop the vehicle's mass to
  // match (the rocket equation in action).
  if (craft.structure && effectiveThrottle > 0) {
    const burned = fuelBurned({
      maxThrust: craft.structure.totalMaxThrust(craft.lastPressureRatio),
      isp: craft.structure.isp(craft.lastPressureRatio),
      throttle: effectiveThrottle,
      fuelMass: craft.structure.stageFuel(),
      elapsedSeconds,
    })
    if (burned > 0) {
      craft.structure.drain(burned)
      if (craft.resources) craft.resources = { ...craft.resources, fuelMass: craft.structure.totalFuel(), mass: craft.structure.aggregate().mass }
    }
  }
  craft.simTime = targetTime

  if (relief && parentCurve) {
    const end = groundState(relief, stateVec, parentCurve, craft.simTime)
    const met = meetGround(relief, {
      start: groundState(relief, prevState, parentCurve, prevTime),
      end,
      startTime: prevTime,
      endTime: craft.simTime,
      clearance: clearanceOf(craft),
      thrustProducing,
      footing: craft.footing,
      speedThreshold: LANDING_SPEED_THRESHOLD,
    })
    const wreck = met.type === 'flying' && !met.held && wreckBelowGround(relief, end)
    const outcome = wreck ? { type: 'crashed' as const, footing: wreck, time: craft.simTime } : met
    craft.footing = outcome.footing
    const parentPosition = evaluateCurve(parentCurve, craft.simTime)
    const parentVelocity = evaluateCurveVelocity(parentCurve, craft.simTime)
    if (outcome.type !== 'flying') {
      craft.surfaceContact = { type: outcome.type, surfaceNormal: fromBodyFixed(outcome.footing.normal, relief.spin, craft.simTime) }
      craft.squareAt = outcome.time + SQUARE_UP_SECONDS
      craft.angularVelocity = [0, 0, 0]
      if (outcome.type === 'crashed') craft.steering = [0, 0, 0]
      standOnGround(craft, relief, outcome.footing, parentPosition, parentVelocity)
    } else if (outcome.held) {
      craft.heldUp = true
      placeOnGround(craft, relief, outcome.held, parentPosition, parentVelocity)
    }
  } else if (craft.surfaceContact.type === 'flying' && parentCurve && parentSurface) {
    const parentPosition = evaluateCurve(parentCurve, craft.simTime)
    const parentVelocity = evaluateCurveVelocity(parentCurve, craft.simTime)
    const previousParentPosition = evaluateCurve(parentCurve, prevTime)
    const relativePosition: Vec3 = [
      stateVec[0] - parentPosition[0],
      stateVec[1] - parentPosition[1],
      stateVec[2] - parentPosition[2],
    ]
    const relativeVelocity: Vec3 = [
      stateVec[3] - parentVelocity[0],
      stateVec[4] - parentVelocity[1],
      stateVec[5] - parentVelocity[2],
    ]
    const previousRelativePosition: Vec3 = [
      prevState[0] - previousParentPosition[0],
      prevState[1] - previousParentPosition[1],
      prevState[2] - previousParentPosition[2],
    ]
    // The base touches when the tracked CoM descends to body radius + clearance.
    const contactRadius = parentSurface.radius + (clearanceOf(craft))
    const segmentContact = classifySurfaceContactAlongSegment({
      previousRelativePosition,
      currentRelativePosition: relativePosition,
      relativeVelocity,
      elapsedSeconds: craft.simTime - prevTime,
      parentRadius: contactRadius,
      landingSpeedThreshold: LANDING_SPEED_THRESHOLD,
    })
    const { rotationAxis: axis, angularVelocity: spin } = parentSurface
    const contact = crashIfSkidding(
      segmentContact,
      relativePosition,
      relativeVelocity,
      [axis[0] * spin, axis[1] * spin, axis[2] * spin],
      LANDING_SPEED_THRESHOLD,
    )
    // The surface only pushes back when the craft is moving into it; an ascending craft flies
    // regardless of thrust (the contact radius grows as fuel drains, so a climbing craft sits
    // briefly "within" it). thrustProducing governs the parked↔dynamic state; this gates the
    // contact force. See surfaceResponse.
    const outwardNormal = normalize(relativePosition)
    const movingIntoSurface =
      relativeVelocity[0] * outwardNormal[0] +
      relativeVelocity[1] * outwardNormal[1] +
      relativeVelocity[2] * outwardNormal[2] <
      0
    const response = surfaceResponse(contact, thrustProducing, movingIntoSurface)
    if ((response === 'crash' || response === 'park') && contact.type !== 'flying') {
      // Touchdown (engine quiet) or crash (too fast): pin to the rotating surface and co-rotate.
      craft.surfaceContact = contact
      craft.landedAt = prevTime + (contact.segmentT ?? 1) * (craft.simTime - prevTime)
      const landed = rotatingSurfaceState({
        landedAt: craft.landedAt,
        simTime: craft.simTime,
        initialSurfaceNormal: contact.surfaceNormal,
        parentPosition,
        parentVelocity,
        parentRadius: contactRadius,
        parentAngularVelocity: parentSurface.angularVelocity,
        parentRotationAxis: parentSurface.rotationAxis,
      })
      stateVec.set([...landed.position, ...landed.velocity])
      if (response === 'crash') {
        craft.angularVelocity = [0, 0, 0]
        craft.steering = [0, 0, 0]
      }
    } else if (response === 'rest') {
      craft.heldUp = true
      // Under power but unable to climb out (sub-TWR): rest on the surface instead of sinking,
      // staying dynamic so it lifts off the moment thrust beats gravity (no flicker). INTERIM,
      // pre-collision — the collision solver replaces this; nothing downstream depends on it.
      const rest = restingContactState({ relativePosition, relativeVelocity, parentPosition, parentVelocity, contactRadius })
      stateVec.set([...rest.position, ...rest.velocity])
    }
  }

  // Off the stage that it stood on. Too little thrust leaves it standing there.
  if (craft.surfaceContact.type === 'flying' && !craft.heldUp) craft.perch = 0
  return burnDeltaV
}

/**
 * Where a craft on the ground now would have been at `time` had it moved over the turning ground as it does now.
 * A curve is drawn a step or two past its end, where one that started in flight, or on a stage since dropped,
 * would swing far off.
 */
function groundBefore(craft: Craft, parentCurve: TrajectoryCurve, time: number): number[] {
  const { stateVec: state } = craft
  const { rotationAxis, angularVelocity: spin } = bodySurfaces.get(craft.parentId)!
  const seconds = craft.simTime - time
  const position = vec3Sub([state[0], state[1], state[2]], evaluateCurve(parentCurve, craft.simTime))
  const velocity = vec3Sub([state[3], state[4], state[5]], evaluateCurveVelocity(parentCurve, craft.simTime))
  const overGround = vec3Sub(velocity, vec3Cross(vec3Scale(rotationAxis, spin), position))
  const back = (v: Vec3) => rotateAroundAxis(v, rotationAxis, -spin * seconds)
  return [
    ...vec3Add(evaluateCurve(parentCurve, time), back(vec3Sub(position, vec3Scale(overGround, seconds)))),
    ...vec3Add(evaluateCurveVelocity(parentCurve, time), back(velocity)),
  ]
}

function setBodyGround(craft: Craft, bodies: BodyGround[]): void {
  for (const [id, rotationPhase, axialTilt, lowest, highest] of bodies) {
    const surface = bodySurfaces.get(id)
    if (!surface || highest <= lowest) continue
    const spin = { rotationPhase, axialTilt, angularVelocity: surface.angularVelocity }
    craft.reliefs.set(id, { held: new HeldGround(id, surface.radius, lowest, highest), radius: surface.radius, lowest, spin })
  }
}

/** Tiles may come early or for any body, and are kept if that body has relief. */
function holdGround(craft: Craft, tiles: TerrainTile[]): void {
  for (const tile of tiles) craft.reliefs.get(tile.id.bodyId)?.held.add(tile)
}

function groundState(relief: Relief, state: Float64Array, parentCurve: TrajectoryCurve, time: number): GroundState {
  const position = evaluateCurve(parentCurve, time)
  const velocity = evaluateCurveVelocity(parentCurve, time)
  return toGroundState(
    relief,
    [state[0] - position[0], state[1] - position[1], state[2] - position[2]],
    [state[3] - velocity[0], state[4] - velocity[1], state[5] - velocity[2]],
    time,
  )
}

function placeOnGround(craft: Craft, relief: Relief, state: GroundState, parentPosition: Vec3, parentVelocity: Vec3): void {
  const { position, velocity } = fromGroundState(relief, state, craft.simTime)
  craft.stateVec.set([...vec3Add(parentPosition, position), ...vec3Add(parentVelocity, velocity)])
}

/** Puts the craft on its footing, rebuilt from the clearance it has now. */
function standOnGround(craft: Craft, relief: Relief, footing: Footing, parentPosition: Vec3, parentVelocity: Vec3): void {
  placeOnGround(craft, relief, standingState(footing, clearanceOf(craft)), parentPosition, parentVelocity)
}

/** Turns the craft this share of the way to standing square to the ground. */
function squareUp(craft: Craft, { spin }: Relief, { normal }: Footing, share: number): void {
  const frame = mat3FromQuaternion(craft.orientation)
  const up = mat3MulVec(frame, [0, 0, 1])
  const target = fromBodyFixed(normal, spin, craft.simTime)
  const across = vec3Cross(up, target)
  const sine = Math.hypot(...across)
  const angle = Math.atan2(sine, vec3Dot(up, target))
  // Upside down any way round will do.
  const axis = sine > 1e-9 ? across : mat3MulVec(frame, [1, 0, 0])
  craft.orientation = rotateOrientationAroundWorldAxis(craft.orientation, axis, angle * Math.min(1, share))
}

/** Twist of the air about the centre of mass in the last step, in the body frame. */
function aeroTorqueBody(craft: Craft): Vec3 {
  return craft.airLoads ? mat3MulVec(mat3Transpose(mat3FromQuaternion(craft.orientation)), craft.airLoads.torqueWorld) : [0, 0, 0]
}

/**
 * Advance vehicle attitude (reaction-wheel control) over `elapsedSeconds`.
 *
 * Frozen above 1× warp: only translation, planet spin (analytic), and landed
 * co-rotation continue then — the vehicle's controlled attitude holds. At 1×
 * the integration is substepped so a long frame (stall or scheduler catch-up)
 * re-evaluates the controller per slice instead of taking one overshooting step.
 */
function advanceAttitude(
  craft: Craft,
  elapsedSeconds: number,
  externalTorque: Vec3 = [0, 0, 0],
  inertiaTensor?: Mat3,
  inertiaInverse?: Mat3 | null,
): void {
  if (elapsedSeconds <= 0) return
  if (shouldStabilizeAngularVelocityForWarp(warpRate)) {
    craft.commandedTorque = [0, 0, 0]
    return
  }
  if (!craft.attitude) {
    // Degenerate path (no attitude model): treat manual torque as a direct rate.
    const torque = desiredControlTorque(craft, craft.orientation, craft.angularVelocity, [0, 0, 0])
    craft.commandedTorque = torque
    craft.angularVelocity = torque
    craft.orientation = integrateOrientation(craft.orientation, craft.angularVelocity, elapsedSeconds)
    return
  }
  const reactionWheelTorque = craft.attitude.reactionWheelTorque
  const result = integrateAttitudeOverStep({
    orientation: craft.orientation,
    angularVelocity: craft.angularVelocity,
    momentOfInertia: craft.attitude.momentOfInertia,
    inertiaTensor,
    inertiaInverse,
    elapsedSeconds,
    // Reaction wheels run normally on every axis; the gimbal's torque arrives
    // via externalTorque. Both are just torques the integrator sums — no
    // actuator allocation is asserted (the gimbal naturally can't roll, so the
    // wheels cover it without being told to).
    torqueFor: (o, w) => desiredControlTorque(craft, o, w, reactionWheelTorque),
    externalTorque,
  })
  // Guard against a pathological blow-up (e.g. a near-singular inertia tensor
  // through the gyroscopic term) producing a non-finite attitude. Commit only
  // finite results; otherwise hold the last good orientation and kill the rate,
  // so a NaN can never persist in worker state or reach the renderer.
  if (result.orientation.every(Number.isFinite) && result.angularVelocity.every(Number.isFinite)) {
    craft.orientation = result.orientation
    craft.angularVelocity = result.angularVelocity
    craft.commandedTorque = result.lastTorque
  } else {
    craft.angularVelocity = [0, 0, 0]
    craft.commandedTorque = [0, 0, 0]
  }
}

/**
 * Desired control torque for a candidate (orientation, angularVelocity), shaped
 * to the given per-axis `maxTorque` budget. Used both by the reaction wheels
 * (budget = wheel torque) and the gimbal solver (budget unbounded — geometry +
 * deflection range are the real limit). Pure w.r.t. the args.
 *
 * Manual pilot input is a per-axis *rate command* the controller seeks with the
 * full available authority (so it works through a strong gimbal, not just as a
 * fixed wheel-sized nudge). On any axis the pilot is actively driving, the rate
 * command replaces the autopilot's hold — so a nudge under SAS/hold repositions
 * the craft, and the autopilot resumes that axis the moment the input is
 * released (holding the new attitude). Axes with no input keep the autopilot.
 */
function desiredControlTorque(craft: Craft, currentOrientation: Quaternion, currentAngularVelocity: Vec3, maxTorque: Vec3): Vec3 {
  if (!craft.attitude) return craft.steering.map((part) => part * REACTION_WHEEL_ANGULAR_RATE) as Vec3

  // Autopilot's hold torque (none in plain manual mode).
  let base: Vec3 = [0, 0, 0]
  const targetForward = craft.attitudeTarget.kind === 'seek-forward' ? craft.attitudeTarget.vector : craft.heldForward
  if (targetForward) {
    base = forwardDirectionHoldTorque({
      currentOrientation,
      targetForward,
      angularVelocity: currentAngularVelocity,
      maxTorque,
      momentOfInertia: craft.attitude.momentOfInertia,
    })
  } else if (craft.attitudeTarget.kind === 'damp') {
    base = angularVelocityDampingTorque({
      angularVelocity: currentAngularVelocity,
      maxTorque,
      momentOfInertia: craft.attitude.momentOfInertia,
    })
  }

  // Manual rate command: the input's share of the manual
  // rate cap, ramped (tap = gentle, hold = builds to full).
  const rateCommand: Vec3 = [
    craft.steering[0] * MAX_MANUAL_ANGULAR_RATE * manualTorqueRampScale(craft.manualHoldTime[0]),
    craft.steering[1] * MAX_MANUAL_ANGULAR_RATE * manualTorqueRampScale(craft.manualHoldTime[1]),
    craft.steering[2] * MAX_MANUAL_ANGULAR_RATE * manualTorqueRampScale(craft.manualHoldTime[2]),
  ]
  const manualSeek = angularRateSeekTorque({
    targetRate: rateCommand,
    angularVelocity: currentAngularVelocity,
    maxTorque,
    momentOfInertia: craft.attitude.momentOfInertia,
  })
  // Per axis: pilot input overrides the autopilot; otherwise hold.
  return [
    craft.steering[0] !== 0 ? manualSeek[0] : base[0],
    craft.steering[1] !== 0 ? manualSeek[1] : base[1],
    craft.steering[2] !== 0 ? manualSeek[2] : base[2],
  ]
}

function normalize(v: Vec3): Vec3 {
  const m = Math.hypot(v[0], v[1], v[2])
  return m > 0 ? [v[0] / m, v[1] / m, v[2] / m] : [1, 0, 0]
}

function rotationAxisFromAxialTilt(axialTiltDegrees: number): Vec3 {
  const tilt = (axialTiltDegrees * Math.PI) / 180
  return normalize([-Math.sin(tilt), Math.cos(tilt), 0])
}
