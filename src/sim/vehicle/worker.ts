/**
 * Vehicle worker — owns vehicle state, runs adaptive integration
 * against gravity interpolated from body trajectory curves.
 *
 * Driven by the bridge via 'advance' messages. No self-scheduling.
 */

import type { AttitudeTarget, BodyGround, TrajectoryCurve, VehicleWorkerInbound } from '../types'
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
  standingState,
  startFooting,
  toGroundState,
  tooFast,
} from './terrainContact'

let vehicleId = ''
let parentId = ''
let stateVec: Float64Array | null = null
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
let resources: VehicleResources | undefined
let engine: VehicleEngine | undefined
let attitude: VehicleAttitude | undefined
let aero: VehicleAero | undefined
/** What the air does to the craft in each stage, once measured. Until then `aero` and the parts' drag areas serve. */
let airTables = new Map<number, Float32Array>()
/**
 * The structural model when the craft has propulsion. Source of truth for mass,
 * CoM, inertia, fuel, and net thrust. For legacy single-body scenarios it's the
 * synthesized 1-part structure (numerically identical to the old model); for an
 * authored tree it carries the real geometry. Null only for unpowered craft.
 */
let structure: VehicleStructure | null = null
/** Per-step thrust + inertia derived from the structure, shared with attitude. */
let thrustForceBody: Vec3 = [0, 0, 0]
let thrustTorqueBody: Vec3 = [0, 0, 0]
let inertiaTensorStep: Mat3 | undefined
let inertiaInverseStep: Mat3 | null | undefined
/** Ambient pressure ratio (0 = vacuum, 1 = sea level) from the last advance. */
let lastPressureRatio = 0
/** Body-frame CoM from the last advance — for the aero (CoP−CoM) torque arm. */
let lastCenterOfMass: Vec3 = [0, 0, 0]
let simTime = 0
let warpRate = 1
let throttle = 0
let orientation: Quaternion = [0, 0, 0, 1]
let angularVelocity: Vec3 = [0, 0, 0]
let manualTorque: Vec3 = [0, 0, 0]
/** Per-axis continuous hold time for manual input, driving the torque ramp. */
let manualHoldTime: Vec3 = [0, 0, 0]
/** Last reaction-wheel torque actually commanded — published for diagnostics. */
let commandedTorque: Vec3 = [0, 0, 0]
let attitudeTarget: AttitudeTarget = { kind: 'manual' }
/** Where 'damp' keeps the nose, once the craft has nearly stopped turning. */
let heldForward: Vec3 | null = null
/** rad/s */
const NEARLY_STILL = 0.05
let surfaceContact: SurfaceContact = { type: 'flying' }
let landedAt = 0
/** Ground of the bodies that have relief; the others are smooth spheres. */
let reliefs = new Map<string, Relief>()
/** What the craft stands on, on a body with relief: parked, or under too little power to lift off. */
let footing: Footing | null = null
/** Sim time at which a craft that has landed stands square to its ground. */
let squareAt = 0
/** Whether the ground stopped a craft under power in the last step. */
let heldUp = false
/** What the air did in the last step; null where there is none. */
let airLoads: AeroForceOutput | null = null

const LANDING_SPEED_THRESHOLD = 10
/** Seconds a craft takes to stand square to its ground after touchdown. */
const SQUARE_UP_SECONDS = 1

/**
 * Longest stretch flown in one go. The ground check follows a straight line across each
 * stretch, and a line across a long arc of a low orbit cuts through the planet.
 */
const MAX_SLICE_SECONDS = 10

function emitControls(): void {
  postMessage({
    type: 'vehicle-controls',
    id: vehicleId,
    parentId,
    throttle,
    orientation,
    angularVelocity,
    attitudeTargetKind: attitudeTarget.kind,
    surfaceState: surfaceContact.type,
    groundClearance: structure?.groundClearance(),
    reactionWheelTorque: attitude?.reactionWheelTorque,
    commandedTorque,
    mass: resources?.mass,
    fuelMass: resources?.fuelMass,
    maxThrust: structure ? structure.totalMaxThrust(lastPressureRatio) : engine?.maxThrust,
    isp: structure ? structure.isp(lastPressureRatio) : engine?.isp,
    currentThrust: structure
      ? structure.stageFuel() > 0
        ? structure.totalMaxThrust(lastPressureRatio) * throttle
        : 0
      : undefined,
    aeroForceWorld: airLoads && shouldEmitAeroForce(airLoads.forceWorld) ? airLoads.forceWorld : undefined,
    ...(airLoads && airReadings(airLoads)),
    currentStage: structure?.currentStage,
    canStage: structure?.canStage(),
    stages: structure?.stageSummaries(),
    // Body-frame CoM so the renderer can pivot the craft about it (it shifts as
    // fuel burns and jumps on staging). The tracked trajectory point is the CoM.
    centerOfMass: structure ? structure.aggregate().centerOfMass : undefined,
    thrustBody: structure ? thrustForceBody : undefined,
    torqueBody: structure ? thrustTorqueBody : undefined,
    pressureRatio: structure ? lastPressureRatio : undefined,
    centerOfPressure: centerOfPressure(),
    centerOfThrust: structure?.centerOfThrust,
  })
}

function airReadings({ diagnostics: { dynamicPressure, mach, speed, relativeAirVelocityWorld } }: AeroForceOutput) {
  const nose = mat3MulVec(mat3FromQuaternion(orientation), [0, 0, 1])
  return {
    dynamicPressure,
    mach,
    windAngle: speed > 0 ? Math.acos(Math.max(-1, Math.min(1, vec3Dot(nose, relativeAirVelocityWorld) / speed))) : 0,
    finAngles: structure?.turnedFins.map((angle, i): [string, number] => [structure!.fins[i].instanceId, angle]),
  }
}

/** Where along the craft the air pushes it aside, for the debug overlay. */
function centerOfPressure(): Vec3 | undefined {
  if (!structure) return undefined
  if (airLoads?.diagnostics.model !== 'measured') return structure.dragArea > 0 ? structure.centerOfPressure : undefined
  const toBody = mat3Transpose(mat3FromQuaternion(orientation))
  const [x, y, z] = mat3MulVec(toBody, airLoads.forceWorld)
  const [turnX, turnY] = mat3MulVec(toBody, airLoads.torqueWorld)
  const aside = x * x + y * y
  // Flying straight into the wind, nothing pushes aside.
  if (aside < 1e-4 * z * z || aside === 0) return undefined
  return [0, 0, lastCenterOfMass[2] + (turnY * x - turnX * y) / aside]
}

function emitCurves(prevTime: number, prevState: Float64Array, burnDeltaV?: number): void {
  if (!stateVec) return

  const curve: TrajectoryCurve = {
    id: vehicleId,
    parentId: '',
    p0: [prevState[0], prevState[1], prevState[2]],
    v0: [prevState[3], prevState[4], prevState[5]],
    t0: prevTime,
    p1: [stateVec[0], stateVec[1], stateVec[2]],
    v1: [stateVec[3], stateVec[4], stateVec[5]],
    t1: simTime,
  }

  postMessage({
    type: 'vehicle-trajectories',
    simTime,
    curves: [curve],
    burnDeltaV,
  })
}

onmessage = (e: MessageEvent<VehicleWorkerInbound>) => {
  const msg = e.data

  if (msg.type === 'init') {
    vehicleId = msg.vehicle.id
    parentId = msg.vehicle.parentId
    const absPos = toAbsolute(msg.vehicle.position)
    stateVec = new Float64Array([
      absPos[0], absPos[1], absPos[2],
      msg.vehicle.velocity[0], msg.vehicle.velocity[1], msg.vehicle.velocity[2],
    ])
    bodyGMs = new Map(msg.bodyGMs)
    bodySurfaces = new Map(msg.bodySurfaces.map(([id, radius, angularVelocity, axialTilt, atmosphere]) => [
      id,
      { radius, angularVelocity, rotationAxis: rotationAxisFromAxialTilt(axialTilt), atmosphere },
    ]))
    bodyRadii = new Map(msg.bodySurfaces.map(([id, radius]) => [id, radius]))
    bodySois = msg.bodySois ?? []
    resources = msg.resources
    engine = msg.engine
    attitude = msg.attitude
    aero = msg.aero
    airTables = new Map()

    // Build the structural model. An authored part tree wins; otherwise, a
    // powered craft gets a degenerate 1-part structure that reproduces the
    // single-body numbers exactly. Unpowered craft (no engine) have none.
    if (msg.parts && msg.parts.length > 0 && msg.partDefs) {
      structure = new VehicleStructure(msg.parts, new Map(msg.partDefs))
    } else if (resources && engine) {
      structure = VehicleStructure.singleBody({
        dryMass: resources.dryMass,
        fuelMass: resources.fuelMass,
        maxThrust: engine.maxThrust,
        isp: engine.isp,
        reactionWheelTorque: attitude?.reactionWheelTorque,
      })
    } else {
      structure = null
    }
    // A multi-part craft without an authored attitude derives its controller
    // limits from geometry (diagonal of the inertia tensor + summed wheels).
    if (structure && !attitude) {
      const agg = structure.aggregate()
      if (agg.inertiaInverse) {
        attitude = {
          momentOfInertia: [agg.inertia[0], agg.inertia[4], agg.inertia[8]],
          reactionWheelTorque: structure.reactionWheelTorque,
        }
      }
    }
    thrustForceBody = [0, 0, 0]
    thrustTorqueBody = [0, 0, 0]
    inertiaTensorStep = undefined
    inertiaInverseStep = undefined
    lastPressureRatio = 0
    lastCenterOfMass = [0, 0, 0]

    simTime = 0
    warpRate = 1
    throttle = 0
    orientation = [0, 0, 0, 1]
    angularVelocity = [0, 0, 0]
    manualTorque = [0, 0, 0]
    manualHoldTime = [0, 0, 0]
    heldForward = null
    attitudeTarget = { kind: 'manual' }
    surfaceContact = { type: 'flying' }
    landedAt = 0
    footing = null
    squareAt = 0
    airLoads = null
    reliefs = new Map()
    setBodyGround(msg.bodyGround ?? [])
    holdGround(msg.groundTiles ?? [])

    const parentCurve = msg.bodyCurves.find((curve) => curve.id === parentId)
    const parentSurface = bodySurfaces.get(parentId)
    if (parentCurve && parentSurface) {
      const parentPosition = evaluateCurve(parentCurve, simTime)
      const parentVelocity = evaluateCurveVelocity(parentCurve, simTime)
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
      // Stand the vehicle up: forward (+Z) radial-out, pitch (+X) along East,
      // yaw (+Y) along North — so the controls map to compass directions.
      const launchFrame = surfaceFrame(relativePosition, parentSurface.rotationAxis)
      if (launchFrame) {
        orientation = quaternionFromBasis(launchFrame.east, launchFrame.north, launchFrame.up)
      }
      // Rest the craft on its base, not its tracked CoM: the contact sphere is the
      // body radius plus the vehicle's ground clearance (CoM-to-base height).
      const contactRadius = parentSurface.radius + (structure?.groundClearance() ?? 0)
      const relief = reliefs.get(parentId)
      if (relief) {
        const start = toGroundState(relief, relativePosition, relativeVelocity, simTime)
        footing = startFooting(relief, start, structure?.groundClearance() ?? 0, LANDING_SPEED_THRESHOLD)
        if (footing) {
          const type = tooFast(start.velocity, footing.normal, LANDING_SPEED_THRESHOLD) ? 'crashed' : 'landed'
          surfaceContact = { type, surfaceNormal: fromBodyFixed(footing.normal, relief.spin, simTime) }
          standOnGround(relief, footing, stateVec, parentPosition, parentVelocity)
          if (type === 'landed') squareUp(relief, footing, 1)
        }
      } else {
        surfaceContact = classifySurfaceContact({
          relativePosition,
          relativeVelocity,
          parentRadius: contactRadius,
          landingSpeedThreshold: LANDING_SPEED_THRESHOLD,
        })
      }
      if (!relief && surfaceContact.type !== 'flying') {
        const landed = rotatingSurfaceState({
          landedAt,
          simTime,
          initialSurfaceNormal: surfaceContact.surfaceNormal,
          parentPosition,
          parentVelocity,
          parentRadius: contactRadius,
          parentAngularVelocity: parentSurface.angularVelocity,
          parentRotationAxis: parentSurface.rotationAxis,
        })
        stateVec.set([...landed.position, ...landed.velocity])
      }
    }

    // Build derivative from initial body curves and integrate to initial time
    const initState = new Float64Array(stateVec)
    emitCurves(0, initState)
    emitControls()
  }

  if (msg.type === 'air-table') airTables.set(msg.stage, msg.table)

  if (msg.type === 'ground') {
    setBodyGround(msg.bodyGround ?? [])
    holdGround(msg.tiles)
  }

  if (msg.type === 'set-throttle') {
    throttle = Math.max(0, Math.min(1, msg.value))
    emitControls()
  }

  if (msg.type === 'set-attitude') {
    manualTorque = [msg.pitch, msg.yaw, msg.roll]
    emitControls()
  }

  if (msg.type === 'set-attitude-target') {
    // High-frequency from the autopilot — don't re-emit controls here.
    // The next `advance` will broadcast updated state.
    attitudeTarget = msg.target
  }

  if (msg.type === 'stage') {
    if (structure) {
      const jettisoned = structure.stage()
      if (jettisoned.length > 0) {
        // Structural-sync: tell the outside render mirror what was dropped.
        postMessage({ type: 'vehicle-structure', id: vehicleId, jettisoned, currentStage: structure.currentStage })
        // Mass/fuel readouts change immediately on a clean step boundary.
        if (resources) {
          const agg = structure.aggregate()
          resources = { dryMass: resources.dryMass, fuelMass: structure.totalFuel(), mass: agg.mass }
        }
        emitControls()
      }
    }
  }

  if (msg.type === 'set-warp') {
    warpRate = msg.rate
    let changedControls = false
    if (shouldStabilizeAngularVelocityForWarp(msg.rate)) {
      angularVelocity = [0, 0, 0]
      manualTorque = [0, 0, 0]
      manualHoldTime = [0, 0, 0]
      attitudeTarget = { kind: 'manual' }
      changedControls = true
    }
    if (shouldDisableThrottleForWarp(msg.rate)) {
      throttle = 0
      changedControls = true
    }
    if (changedControls) emitControls()
  }

  if (msg.type === 'advance') {
    if (!stateVec) return
    const targetTime = msg.targetTime
    if (targetTime <= simTime) {
      emitCurves(simTime, new Float64Array(stateVec))
      return
    }

    const startTime = simTime
    const startState = new Float64Array(stateVec)
    const slices = Math.ceil((targetTime - startTime) / MAX_SLICE_SECONDS)
    let burnDeltaV: number | undefined
    for (let i = 1; i <= slices; i++) {
      const sliceEnd = i === slices ? targetTime : startTime + i * MAX_SLICE_SECONDS
      // A planned burn only runs at 1x warp, where a frame is a single slice.
      burnDeltaV = advanceSlice(msg, stateVec, sliceEnd)
    }
    const relief = reliefs.get(parentId)
    const parentCurve = msg.bodyCurves.find((curve) => curve.id === parentId)
    if (parentCurve && (surfaceContact.type !== 'flying' || heldUp)) startState.set(groundBefore(stateVec, parentCurve, startTime))
    if (relief && parentCurve) forgetFarGround(relief, groundState(relief, stateVec, parentCurve, simTime).position)
    emitCurves(startTime, startState, burnDeltaV)
    emitControls()
  }
}

/** Fly (or sit on the ground) until `targetTime`. Returns the planned burn's delivered ΔV, if any. */
function advanceSlice(
  msg: Extract<VehicleWorkerInbound, { type: 'advance' }>,
  stateVec: Float64Array,
  targetTime: number,
): number | undefined {
  const prevTime = simTime
  const prevState = new Float64Array(stateVec)
  const elapsedSeconds = targetTime - simTime
  manualHoldTime = advanceManualHoldTime(manualHoldTime, manualTorque, elapsedSeconds)
  airLoads = null
  heldUp = false
  if (attitudeTarget.kind !== 'damp' || manualTorque[0] || manualTorque[1] || surfaceContact.type !== 'flying') heldForward = null
  else if (!heldForward && Math.hypot(angularVelocity[0], angularVelocity[1]) < NEARLY_STILL) heldForward = mat3MulVec(mat3FromQuaternion(orientation), [0, 0, 1])

  if (surfaceContact.type === 'flying') {
    const position: Vec3 = [stateVec[0], stateVec[1], stateVec[2]]
    parentId = dominantBody(
      position,
      bodySois.flatMap(([id, soiRadius]) => {
        const curve = msg.bodyCurves.find((c) => c.id === id)
        return curve ? [{ id, position: evaluateCurve(curve, simTime), soiRadius }] : []
      }),
      parentId,
    )
  }

  // Aggregate the structure for this step: mass / CoM / inertia all follow the
  // current fuel. Propellant limits thrust — full throttle while fuel lasts,
  // scaled down on the step that empties the tank, zero when dry. Net thrust
  // (force + torque about the CoM) and the inertia tensor are stashed for the
  // derivative and the attitude integrator below.
  const parentCurve = msg.bodyCurves.find((curve) => curve.id === parentId)
  const parentSurface = bodySurfaces.get(parentId)
  const relief = reliefs.get(parentId)

  // Ambient pressure ratio (0 = vacuum, 1 = sea level) for atmospheric engine
  // performance. For an isothermal exponential atmosphere pressure tracks
  // density, so the ratio is just density / surface density at this altitude.
  let pressureRatio = 0
  if (parentCurve && parentSurface?.atmosphere) {
    const parentPosition = evaluateCurve(parentCurve, simTime)
    const altitude = Math.hypot(
      stateVec[0] - parentPosition[0],
      stateVec[1] - parentPosition[1],
      stateVec[2] - parentPosition[2],
    ) - parentSurface.radius
    const density = exponentialAtmosphereDensity(parentSurface.atmosphere, altitude)
    pressureRatio = Math.min(1, Math.max(0, density / parentSurface.atmosphere.surfaceDensity))
  }
  lastPressureRatio = pressureRatio

  let effectiveThrottle = throttle
  let burnDeltaV: number | undefined
  thrustForceBody = [0, 0, 0]
  thrustTorqueBody = [0, 0, 0]
  inertiaTensorStep = undefined
  inertiaInverseStep = undefined
  if (structure) {
    const agg = structure.aggregate()
    lastCenterOfMass = agg.centerOfMass
    if (resources) resources = { dryMass: resources.dryMass, fuelMass: structure.totalFuel(), mass: agg.mass }
    effectiveThrottle = fuelLimitedThrottle({
      maxThrust: structure.totalMaxThrust(pressureRatio),
      isp: structure.isp(pressureRatio),
      throttle,
      fuelMass: structure.stageFuel(),
      elapsedSeconds,
    })
    // Use the geometric tensor only when it inverts (a real multi-part craft).
    // The synthesized single-body case stays on the authored diagonal MoI.
    if (agg.inertiaInverse) {
      inertiaTensorStep = agg.inertia
      inertiaInverseStep = agg.inertiaInverse
      if (attitude) attitude.momentOfInertia = [agg.inertia[0], agg.inertia[4], agg.inertia[8]]
    }

    // Gimbaled thrust: point the engines toward the controller's desired
    // steering torque; the deflected thrust imparts a torque from each engine's
    // mount point, and the integrator + reaction wheels take it from there. The
    // deflection range is the only limit; a centered engine has no moment arm,
    // so the solve yields no deflection and the craft just steers with wheels.
    const desired = attitude
      ? desiredControlTorque(orientation, angularVelocity, [Infinity, Infinity, Infinity])
      : ([0, 0, 0] as Vec3)
    const { gx, gy } = structure.solveGimbal(agg.centerOfMass, effectiveThrottle, desired[0], desired[1], pressureRatio)
    structure.moveGimbals(gx, gy, elapsedSeconds)
    const thrust = structure.netThrustBodyGimbaled(effectiveThrottle, agg.centerOfMass, pressureRatio)
    thrustForceBody = thrust.force
    thrustTorqueBody = thrust.torque

    // Planned burn: shorten the last step's thrust so the burn ends on the
    // exact ΔV instead of overshooting by up to a frame, then cut the engine.
    if (msg.burn && effectiveThrottle > 0) {
      const force = mat3MulVec(mat3FromQuaternion(orientation), thrustForceBody)
      const [dx, dy, dz] = msg.burn.direction
      burnDeltaV = ((force[0] * dx + force[1] * dy + force[2] * dz) / agg.mass) * elapsedSeconds
      if (burnDeltaV > 0 && burnDeltaV >= msg.burn.remaining) {
        const scale = msg.burn.remaining / burnDeltaV
        thrustForceBody = [thrustForceBody[0] * scale, thrustForceBody[1] * scale, thrustForceBody[2] * scale]
        thrustTorqueBody = [thrustTorqueBody[0] * scale, thrustTorqueBody[1] * scale, thrustTorqueBody[2] * scale]
        effectiveThrottle *= scale
        burnDeltaV = msg.burn.remaining
        throttle = 0
      }
    }
  }

  // Under power = actually producing thrust force this step (engine + fuel + throttle). This,
  // not a TWR or thrust-direction test, is what takes the craft out of the parked "landed"
  // state: throttle up and you're a dynamic body; gravity (and, later, the collision solver)
  // decide whether you really leave the ground.
  const thrustProducing = structure
    ? Math.hypot(thrustForceBody[0], thrustForceBody[1], thrustForceBody[2]) > 0
    : effectiveThrottle > 0 && engine != null && (resources?.fuelMass ?? 0) > 0

  if (surfaceContact.type !== 'flying' && parentCurve && parentSurface) {
    if (surfaceContact.type === 'landed' && thrustProducing) {
      // Producing thrust → leave the parked state; fall through to full integration below.
      // Whether it actually rises is decided by the physics, not here.
      surfaceContact = { type: 'flying' }
    } else if (relief && footing) {
      simTime = targetTime
      standOnGround(relief, footing, stateVec, evaluateCurve(parentCurve, simTime), evaluateCurveVelocity(parentCurve, simTime))
      orientation = rotateOrientationAroundWorldAxis(
        orientation,
        parentSurface.rotationAxis,
        parentSurface.angularVelocity * elapsedSeconds,
      )
      // Only the ground turns a craft that stands on it, never its controls, so this goes on under warp too.
      angularVelocity = [0, 0, 0]
      commandedTorque = [0, 0, 0]
      if (surfaceContact.type === 'landed' && prevTime < squareAt) {
        squareUp(relief, footing, elapsedSeconds / (squareAt - prevTime))
      }
      return undefined
    } else {
      // Parked at rest (engine quiet, or crashed): pin to the rotating surface and co-rotate.
      const parentPosition = evaluateCurve(parentCurve, targetTime)
      const parentVelocity = evaluateCurveVelocity(parentCurve, targetTime)
      const landed = rotatingSurfaceState({
        landedAt,
        simTime: targetTime,
        initialSurfaceNormal: surfaceContact.surfaceNormal,
        parentPosition,
        parentVelocity,
        parentRadius: parentSurface.radius + (structure?.groundClearance() ?? 0),
        parentAngularVelocity: parentSurface.angularVelocity,
        parentRotationAxis: parentSurface.rotationAxis,
      })
      stateVec.set([...landed.position, ...landed.velocity])
      advanceAttitude(elapsedSeconds, thrustTorqueBody, inertiaTensorStep, inertiaInverseStep)
      // Co-rotate with the parent so a landed vehicle's orientation tracks
      // the surface it's glued to instead of drifting in inertial space.
      orientation = rotateOrientationAroundWorldAxis(
        orientation,
        parentSurface.rotationAxis,
        parentSurface.angularVelocity * elapsedSeconds,
      )
      simTime = targetTime
      return undefined
    }
  }

  // Drag reference area follows the active parts (so it shrinks on staging
  // instead of flying the whole rocket's frontal area on a bare capsule).
  const stepAero = aero && structure && structure.dragArea > 0
    ? { ...aero, referenceArea: structure.dragArea }
    : aero

  const table = structure && airTables.get(structure.currentStage)
  // The fins do what the engines leave. Nothing steers under warp.
  const finTorque = shouldStabilizeAngularVelocityForWarp(warpRate) || !attitude
    ? [0, 0, 0] as Vec3
    : vec3Sub(desiredControlTorque(orientation, angularVelocity, [Infinity, Infinity, Infinity]), thrustTorqueBody)

  const deriv = vehicleDerivatives({
    gravity: pointMassDerivatives(msg.bodyCurves, bodyGMs, bodyRadii),
    parentId,
    bodyCurves: msg.bodyCurves,
    bodySurfaces,
    resources,
    engine,
    aero: stepAero,
    air: table && structure ? { table, centerOfMass: lastCenterOfMass, fins: structure.fins, finAngles: structure.turnedFins, wanted: finTorque } : undefined,
    orientation,
    angularVelocity,
    throttle: effectiveThrottle,
    simTime,
    onAeroForce: (loads) => {
      airLoads = loads
    },
    // Spine path: net thrust force + current mass from the structure.
    thrustBodyForce: structure ? thrustForceBody : undefined,
    thrustMass: structure ? resources?.mass : undefined,
  })

  advanceTo(stateVec, simTime, targetTime, deriv, 1e-10)
  // Set by onAeroForce, which the compiler does not see.
  structure?.moveFins((airLoads as AeroForceOutput | null)?.finTargets ?? [], elapsedSeconds)
  // Aerodynamic torque: drag acts at the center of pressure, so its offset from
  // the CoM (rotated into the body frame) gives a torque that weathervanes the
  // craft prograde when the CoP is behind the CoM, or tumbles it when ahead.
  advanceAttitude(elapsedSeconds, vec3Add(thrustTorqueBody, aeroTorqueBody()), inertiaTensorStep, inertiaInverseStep)
  // Burn the propellant this step consumed and drop the vehicle's mass to
  // match (the rocket equation in action).
  if (structure && effectiveThrottle > 0) {
    const burned = fuelBurned({
      maxThrust: structure.totalMaxThrust(lastPressureRatio),
      isp: structure.isp(lastPressureRatio),
      throttle: effectiveThrottle,
      fuelMass: structure.stageFuel(),
      elapsedSeconds,
    })
    if (burned > 0) {
      structure.drain(burned)
      if (resources) resources = { ...resources, fuelMass: structure.totalFuel(), mass: structure.aggregate().mass }
    }
  }
  simTime = targetTime

  if (relief && parentCurve) {
    const outcome = meetGround(relief, {
      start: groundState(relief, prevState, parentCurve, prevTime),
      end: groundState(relief, stateVec, parentCurve, simTime),
      startTime: prevTime,
      endTime: simTime,
      clearance: structure?.groundClearance() ?? 0,
      thrustProducing,
      footing,
      speedThreshold: LANDING_SPEED_THRESHOLD,
    })
    footing = outcome.footing
    const parentPosition = evaluateCurve(parentCurve, simTime)
    const parentVelocity = evaluateCurveVelocity(parentCurve, simTime)
    if (outcome.type !== 'flying') {
      surfaceContact = { type: outcome.type, surfaceNormal: fromBodyFixed(outcome.footing.normal, relief.spin, simTime) }
      squareAt = outcome.time + SQUARE_UP_SECONDS
      angularVelocity = [0, 0, 0]
      if (outcome.type === 'crashed') manualTorque = [0, 0, 0]
      standOnGround(relief, outcome.footing, stateVec, parentPosition, parentVelocity)
    } else if (outcome.held) {
      heldUp = true
      placeOnGround(relief, outcome.held, stateVec, parentPosition, parentVelocity)
    }
  } else if (surfaceContact.type === 'flying' && parentCurve && parentSurface) {
    const parentPosition = evaluateCurve(parentCurve, simTime)
    const parentVelocity = evaluateCurveVelocity(parentCurve, simTime)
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
    const contactRadius = parentSurface.radius + (structure?.groundClearance() ?? 0)
    const segmentContact = classifySurfaceContactAlongSegment({
      previousRelativePosition,
      currentRelativePosition: relativePosition,
      relativeVelocity,
      elapsedSeconds: simTime - prevTime,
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
      surfaceContact = contact
      landedAt = prevTime + (contact.segmentT ?? 1) * (simTime - prevTime)
      const landed = rotatingSurfaceState({
        landedAt,
        simTime,
        initialSurfaceNormal: contact.surfaceNormal,
        parentPosition,
        parentVelocity,
        parentRadius: contactRadius,
        parentAngularVelocity: parentSurface.angularVelocity,
        parentRotationAxis: parentSurface.rotationAxis,
      })
      stateVec.set([...landed.position, ...landed.velocity])
      if (response === 'crash') {
        angularVelocity = [0, 0, 0]
        manualTorque = [0, 0, 0]
      }
    } else if (response === 'rest') {
      heldUp = true
      // Under power but unable to climb out (sub-TWR): rest on the surface instead of sinking,
      // staying dynamic so it lifts off the moment thrust beats gravity (no flicker). INTERIM,
      // pre-collision — the collision solver replaces this; nothing downstream depends on it.
      const rest = restingContactState({ relativePosition, relativeVelocity, parentPosition, parentVelocity, contactRadius })
      stateVec.set([...rest.position, ...rest.velocity])
    }
  }

  return burnDeltaV
}

/**
 * Where a craft on the ground now would have been at `time` had it moved over the turning ground as it does now.
 * A curve is drawn a step or two past its end, where one that started in flight, or on a stage since dropped,
 * would swing far off.
 */
function groundBefore(state: Float64Array, parentCurve: TrajectoryCurve, time: number): number[] {
  const { rotationAxis, angularVelocity: spin } = bodySurfaces.get(parentId)!
  const seconds = simTime - time
  const position = vec3Sub([state[0], state[1], state[2]], evaluateCurve(parentCurve, simTime))
  const velocity = vec3Sub([state[3], state[4], state[5]], evaluateCurveVelocity(parentCurve, simTime))
  const overGround = vec3Sub(velocity, vec3Cross(vec3Scale(rotationAxis, spin), position))
  const back = (v: Vec3) => rotateAroundAxis(v, rotationAxis, -spin * seconds)
  return [
    ...vec3Add(evaluateCurve(parentCurve, time), back(vec3Sub(position, vec3Scale(overGround, seconds)))),
    ...vec3Add(evaluateCurveVelocity(parentCurve, time), back(velocity)),
  ]
}

function setBodyGround(bodies: BodyGround[]): void {
  for (const [id, rotationPhase, axialTilt, lowest, highest] of bodies) {
    const surface = bodySurfaces.get(id)
    if (!surface || highest <= lowest) continue
    const spin = { rotationPhase, axialTilt, angularVelocity: surface.angularVelocity }
    reliefs.set(id, { held: new HeldGround(id, surface.radius, lowest, highest), radius: surface.radius, spin })
  }
}

/** Tiles may come early or for any body, and are kept if that body has relief. */
function holdGround(tiles: TerrainTile[]): void {
  for (const tile of tiles) reliefs.get(tile.id.bodyId)?.held.add(tile)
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

function placeOnGround(relief: Relief, state: GroundState, stateVec: Float64Array, parentPosition: Vec3, parentVelocity: Vec3): void {
  const { position, velocity } = fromGroundState(relief, state, simTime)
  stateVec.set([...vec3Add(parentPosition, position), ...vec3Add(parentVelocity, velocity)])
}

/** Puts the craft on its footing, rebuilt from the clearance it has now. */
function standOnGround(relief: Relief, footing: Footing, stateVec: Float64Array, parentPosition: Vec3, parentVelocity: Vec3): void {
  placeOnGround(relief, standingState(footing, structure?.groundClearance() ?? 0), stateVec, parentPosition, parentVelocity)
}

/** Turns the craft this share of the way to standing square to the ground. */
function squareUp({ spin }: Relief, { normal }: Footing, share: number): void {
  const frame = mat3FromQuaternion(orientation)
  const up = mat3MulVec(frame, [0, 0, 1])
  const target = fromBodyFixed(normal, spin, simTime)
  const across = vec3Cross(up, target)
  const sine = Math.hypot(...across)
  const angle = Math.atan2(sine, vec3Dot(up, target))
  // Upside down any way round will do.
  const axis = sine > 1e-9 ? across : mat3MulVec(frame, [1, 0, 0])
  orientation = rotateOrientationAroundWorldAxis(orientation, axis, angle * Math.min(1, share))
}

/**
 * Aerodynamic torque in the body frame. Once the craft is measured, its loads say; until then, drag (a world-frame force) acting at the
 * center of pressure produces (CoP − CoM) × F about the CoM. Zero without a
 * structural aero model. The drag force was captured during the last derivative
 * evaluation; rotate it into the body frame for the (body-frame) attitude step.
 */
function aeroTorqueBody(): Vec3 {
  if (!structure || !airLoads) return [0, 0, 0]
  const toBody = mat3Transpose(mat3FromQuaternion(orientation))
  if (airLoads.diagnostics.model === 'measured') return mat3MulVec(toBody, airLoads.torqueWorld)
  if (structure.dragArea <= 0) return [0, 0, 0]
  const arm = vec3Sub(structure.centerOfPressure, lastCenterOfMass)
  const forceBody = mat3MulVec(toBody, airLoads.forceWorld)
  return vec3Cross(arm, forceBody)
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
  elapsedSeconds: number,
  externalTorque: Vec3 = [0, 0, 0],
  inertiaTensor?: Mat3,
  inertiaInverse?: Mat3 | null,
): void {
  if (elapsedSeconds <= 0) return
  if (shouldStabilizeAngularVelocityForWarp(warpRate)) {
    commandedTorque = [0, 0, 0]
    return
  }
  if (!attitude) {
    // Degenerate path (no attitude model): treat manual torque as a direct rate.
    const torque = desiredControlTorque(orientation, angularVelocity, [0, 0, 0])
    commandedTorque = torque
    angularVelocity = torque
    orientation = integrateOrientation(orientation, angularVelocity, elapsedSeconds)
    return
  }
  const reactionWheelTorque = attitude.reactionWheelTorque
  const result = integrateAttitudeOverStep({
    orientation,
    angularVelocity,
    momentOfInertia: attitude.momentOfInertia,
    inertiaTensor,
    inertiaInverse,
    elapsedSeconds,
    // Reaction wheels run normally on every axis; the gimbal's torque arrives
    // via externalTorque. Both are just torques the integrator sums — no
    // actuator allocation is asserted (the gimbal naturally can't roll, so the
    // wheels cover it without being told to).
    torqueFor: (o, w) => desiredControlTorque(o, w, reactionWheelTorque),
    externalTorque,
  })
  // Guard against a pathological blow-up (e.g. a near-singular inertia tensor
  // through the gyroscopic term) producing a non-finite attitude. Commit only
  // finite results; otherwise hold the last good orientation and kill the rate,
  // so a NaN can never persist in worker state or reach the renderer.
  if (result.orientation.every(Number.isFinite) && result.angularVelocity.every(Number.isFinite)) {
    orientation = result.orientation
    angularVelocity = result.angularVelocity
    commandedTorque = result.lastTorque
  } else {
    angularVelocity = [0, 0, 0]
    commandedTorque = [0, 0, 0]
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
function desiredControlTorque(currentOrientation: Quaternion, currentAngularVelocity: Vec3, maxTorque: Vec3): Vec3 {
  if (!attitude) return manualTorque

  // Autopilot's hold torque (none in plain manual mode).
  let base: Vec3 = [0, 0, 0]
  const targetForward = attitudeTarget.kind === 'seek-forward' ? attitudeTarget.vector : heldForward
  if (targetForward) {
    base = forwardDirectionHoldTorque({
      currentOrientation,
      targetForward,
      angularVelocity: currentAngularVelocity,
      maxTorque,
      momentOfInertia: attitude.momentOfInertia,
    })
  } else if (attitudeTarget.kind === 'damp') {
    base = angularVelocityDampingTorque({
      angularVelocity: currentAngularVelocity,
      maxTorque,
      momentOfInertia: attitude.momentOfInertia,
    })
  }

  // Manual rate command: direction from the input, magnitude up to the manual
  // rate cap, ramped (tap = gentle, hold = builds to full).
  const rateCommand: Vec3 = [
    manualTorque[0] !== 0 ? Math.sign(manualTorque[0]) * MAX_MANUAL_ANGULAR_RATE * manualTorqueRampScale(manualHoldTime[0]) : 0,
    manualTorque[1] !== 0 ? Math.sign(manualTorque[1]) * MAX_MANUAL_ANGULAR_RATE * manualTorqueRampScale(manualHoldTime[1]) : 0,
    manualTorque[2] !== 0 ? Math.sign(manualTorque[2]) * MAX_MANUAL_ANGULAR_RATE * manualTorqueRampScale(manualHoldTime[2]) : 0,
  ]
  const manualSeek = angularRateSeekTorque({
    targetRate: rateCommand,
    angularVelocity: currentAngularVelocity,
    maxTorque,
    momentOfInertia: attitude.momentOfInertia,
  })
  // Per axis: pilot input overrides the autopilot; otherwise hold.
  return [
    manualTorque[0] !== 0 ? manualSeek[0] : base[0],
    manualTorque[1] !== 0 ? manualSeek[1] : base[1],
    manualTorque[2] !== 0 ? manualSeek[2] : base[2],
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
