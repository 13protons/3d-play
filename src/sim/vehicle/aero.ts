import { allFins, steerFins, type Fin } from '../aero/fins'
import { airLoads } from '../aero/table'
import type { Quaternion, Vec3 } from './controls'
import { mat3FromQuaternion, mat3MulVec, mat3Transpose, vec3Add, vec3Cross, vec3Sub } from './mat3'

/** m/s. shortcut: the same at any height, upgrade when atmospheres have temperatures */
export const SPEED_OF_SOUND = 320

export interface InlineAtmosphere {
  loadRadiusMultiplier: number
  model: 'exponential'
  surfaceDensity: number
  scaleHeight: number
  maxAltitude: number
}

/** How the air turns a craft made of parts, all in its body frame. */
export interface CraftAir {
  /** Once measured from the craft's shape; until then `aero` serves. */
  table?: Float32Array
  centerOfMass: Vec3
  /** Where the drag of `aero` pushes. */
  centerOfPressure: Vec3
  fins: Fin[]
  /** Radians each fin is turned by. */
  finAngles: number[]
  /** Body-frame twist (N m) for the fins to steer with. */
  wanted: Vec3
}

export interface AeroForceInput {
  vehicle: {
    vehicleId: string
    parentId: string
    simTime: number
    position: Vec3
    velocity: Vec3
    orientation: Quaternion
    angularVelocity: Vec3
  }
  resources?: { dryMass: number; fuelMass: number; mass: number }
  aero?: {
    model: 'simple-drag'
    dragCoefficient: number
    referenceArea: number
    referenceLength?: number
    centerOfPressureBody?: Vec3
  }
  air?: CraftAir
  parent: {
    id: string
    radius: number
    position: Vec3
    velocity: Vec3
    angularVelocity: number
    rotationAxisWorld: Vec3
    atmosphere?: InlineAtmosphere
  }
}

export interface AeroForceOutput {
  forceWorld: Vec3
  /** About the centre of mass. */
  torqueWorld: Vec3
  /** Radians each fin is to turn to, to steer as wanted. */
  finTargets: number[]
  diagnostics: {
    density: number
    dynamicPressure: number
    mach: number
    altitude: number
    speed: number
    atmosphereVelocityWorld: Vec3
    relativeAirVelocityWorld: Vec3
    model: 'simple-drag' | 'measured' | 'none'
  }
}

export function exponentialAtmosphereDensity(
  atmosphere: InlineAtmosphere,
  altitude: number,
): number {
  if (altitude > atmosphere.maxAltitude) return 0
  return atmosphere.surfaceDensity * Math.exp(-Math.max(0, altitude) / atmosphere.scaleHeight)
}

export function computeAeroForce(input: AeroForceInput): AeroForceOutput {
  const relativePosition = subtract(input.vehicle.position, input.parent.position)
  const altitude = magnitude(relativePosition) - input.parent.radius
  const atmosphereVelocityWorld = add(
    input.parent.velocity,
    cross(scale(input.parent.rotationAxisWorld, input.parent.angularVelocity), relativePosition),
  )
  const relativeAirVelocityWorld = subtract(input.vehicle.velocity, atmosphereVelocityWorld)
  const speed = magnitude(relativeAirVelocityWorld)

  const zero = (density = 0, dynamicPressure = 0): AeroForceOutput => ({
    forceWorld: [0, 0, 0],
    torqueWorld: [0, 0, 0],
    finTargets: [],
    diagnostics: {
      density,
      dynamicPressure,
      mach: speed / SPEED_OF_SOUND,
      altitude,
      speed,
      atmosphereVelocityWorld,
      relativeAirVelocityWorld,
      model: 'none',
    },
  })

  const { atmosphere } = input.parent
  if (!input.resources || !(input.aero || input.air) || !atmosphere || speed <= 0) return zero()
  if (magnitude(relativePosition) > input.parent.radius * atmosphere.loadRadiusMultiplier) return zero()

  const density = exponentialAtmosphereDensity(atmosphere, altitude)
  if (density <= 0) return zero()

  const dynamicPressure = 0.5 * density * speed * speed
  const plainDrag = () => scale(relativeAirVelocityWorld, -dynamicPressure * (input.aero ? input.aero.dragCoefficient * input.aero.referenceArea : 0) / speed)
  let forceWorld: Vec3
  let torqueWorld: Vec3 = [0, 0, 0]
  let finTargets: number[] = []
  if (input.air) {
    const toWorld = mat3FromQuaternion(input.vehicle.orientation)
    const { table, centerOfMass, centerOfPressure, fins, finAngles, wanted } = input.air
    const flow = {
      velocity: mat3MulVec(mat3Transpose(toWorld), relativeAirVelocityWorld),
      spin: input.vehicle.angularVelocity,
      centerOfMass,
      density,
      speedOfSound: SPEED_OF_SOUND,
    }
    const plain = mat3MulVec(mat3Transpose(toWorld), plainDrag())
    const body = table ? airLoads(table, flow) : { force: plain, torque: vec3Cross(vec3Sub(centerOfPressure, centerOfMass), plain) }
    finTargets = steerFins(fins, wanted, flow)
    const finned = allFins(fins, finAngles, flow)
    forceWorld = mat3MulVec(toWorld, vec3Add(body.force, finned.force))
    torqueWorld = mat3MulVec(toWorld, vec3Add(body.torque, finned.torque))
  } else {
    forceWorld = plainDrag()
  }

  if (![...forceWorld, ...torqueWorld].every(Number.isFinite)) return zero(density, dynamicPressure)

  return {
    forceWorld,
    torqueWorld,
    finTargets,
    diagnostics: {
      density,
      dynamicPressure,
      mach: speed / SPEED_OF_SOUND,
      altitude,
      speed,
      atmosphereVelocityWorld,
      relativeAirVelocityWorld,
      model: input.air?.table ? 'measured' : 'simple-drag',
    },
  }
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function scale(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function magnitude(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2])
}
