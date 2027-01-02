import { Quaternion, Vector3 } from 'three'
import { ARRIVING, fallTime, type FlightMoment } from '../audio/flightMusic'
import { evaluateCurve, evaluateCurveVelocity } from '../sim/curves'
import { toBodyFixed } from '../sim/terrain/bodyFrame'
import { heightAt } from '../sim/terrain/tile'
import { vec3Sub } from '../sim/vehicle/mat3'
import { computeFlightReferenceFrame, rotationAxisFromAxialTilt, type Vec3 } from '../sim/vehicle/referenceFrame'
import { highestGround } from './contactGround'
import { groundUnder } from './terrain'
import { useTrajectoriesStore, type BodyMeta } from './trajectories'

/** In radii of the body: past this, a flight is on its way somewhere and not circling. */
const AWAY = 10
/** An orbit counts once its lowest point is this high, in metres, and above any air and mountains. */
const ORBIT = 20_000

/** Height of the ground straight below, from the finest tile held now; null without one. */
export function groundHeightBelow(body: BodyMeta, relativePosition: Vec3, simTime: number): number | null {
  const direction = toBodyFixed(relativePosition, body, simTime)
  const tile = groundUnder(body.id, direction)
  return tile ? heightAt(tile, direction) : null
}

/** What the flight is doing now; null until the craft and its body are known. */
export function flightMoment(): FlightMoment | null {
  const { vehicles, playerVehicleId, vehicleControls, bodies, curves, getSimTime, warpRate } = useTrajectoriesStore.getState()
  const vehicle = vehicles[playerVehicleId]
  const controls = vehicle && vehicleControls[vehicle.id]
  const body = vehicle && bodies[vehicle.parentId]
  const path = vehicle && curves[vehicle.id]
  const bodyPath = body && curves[body.id]
  if (!controls || !path || !bodyPath) return null

  const time = getSimTime()
  const position = vec3Sub(evaluateCurve(path, time), evaluateCurve(bodyPath, time))
  const velocity = vec3Sub(evaluateCurveVelocity(path, time), evaluateCurveVelocity(bodyPath, time))
  const input = {
    relativePosition: position,
    relativeVelocity: velocity,
    parentRadius: body.radius,
    parentGm: body.gm,
    parentAngularVelocity: body.angularVelocity,
    parentRotationAxis: rotationAxisFromAxialTilt(body.axialTilt),
    surfaceState: controls.surfaceState,
  }
  const { orbit, altitude, radialOut } = computeFlightReferenceFrame(input)
  const clear = Math.max(ORBIT, body.airHeight ?? 0, highestGround(body.id))
  const circles = (o: typeof orbit) => o.kind === 'closed' && o.periapsisAltitude > clear
  // Gravity alone changes no orbit, so only the engine's push has to be added.
  const thrust = controls.currentThrust ?? 0
  const push = new Vector3(0, 0, (thrust / (controls.mass || Infinity)) * ARRIVING * warpRate).applyQuaternion(new Quaternion(...controls.orientation))
  const soon = { ...input, relativeVelocity: [velocity[0] + push.x, velocity[1] + push.y, velocity[2] + push.z] as Vec3 }
  const up = velocity[0] * radialOut[0] + velocity[1] * radialOut[1] + velocity[2] * radialOut[2]
  const ground = body.hasTerrain ? (groundHeightBelow(body, position, time) ?? 0) : 0
  return {
    surface: controls.heldUp ? 'landed' : controls.surfaceState,
    bodyId: body.id,
    orbiting: circles(orbit),
    arriving: thrust > 0 && circles(computeFlightReferenceFrame(soon).orbit),
    away: body.parentId === null || altitude > AWAY * body.radius,
    burning: thrust > 0,
    secondsToGround:
      orbit.kind === 'impacting'
        ? fallTime(altitude - ground - (controls.groundClearance ?? 0), -up, Math.sqrt(Math.max(0, Math.hypot(...velocity) ** 2 - up ** 2)), altitude + body.radius, body.gm)
        : Infinity,
  }
}
