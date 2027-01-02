import { fallTime, type FlightMoment } from '../audio/flightMusic'
import { evaluateCurve, evaluateCurveVelocity } from '../sim/curves'
import { toBodyFixed } from '../sim/terrain/bodyFrame'
import { heightAt } from '../sim/terrain/tile'
import { computeFlightReferenceFrame, rotationAxisFromAxialTilt, type Vec3 } from '../sim/vehicle/referenceFrame'
import { highestGround } from './contactGround'
import { groundUnder } from './terrain'
import { useTrajectoriesStore, type BodyMeta } from './trajectories'

/** In radii of the body: past this, a flight is on its way somewhere and not circling. */
const AWAY = 10

/** Height of the ground straight below, from the finest tile held now; null without one. */
export function groundHeightBelow(body: BodyMeta, relativePosition: Vec3, simTime: number): number | null {
  const direction = toBodyFixed(relativePosition, body, simTime)
  const tile = groundUnder(body.id, direction)
  return tile ? heightAt(tile, direction) : null
}

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

/** What the flight is doing now; null until the craft and its body are known. */
export function flightMoment(): FlightMoment | null {
  const { vehicles, vehicleControls, bodies, curves, getSimTime } = useTrajectoriesStore.getState()
  const vehicle = Object.values(vehicles)[0]
  const controls = vehicle && vehicleControls[vehicle.id]
  const body = vehicle && bodies[vehicle.parentId]
  const path = vehicle && curves[vehicle.id]
  const bodyPath = body && curves[body.id]
  if (!controls || !path || !bodyPath) return null

  const time = getSimTime()
  const position = minus(evaluateCurve(path, time), evaluateCurve(bodyPath, time))
  const velocity = minus(evaluateCurveVelocity(path, time), evaluateCurveVelocity(bodyPath, time))
  const { orbit, altitude, radialOut } = computeFlightReferenceFrame({
    relativePosition: position,
    relativeVelocity: velocity,
    parentRadius: body.radius,
    parentGm: body.gm,
    parentAngularVelocity: body.angularVelocity,
    parentRotationAxis: rotationAxisFromAxialTilt(body.axialTilt),
    surfaceState: controls.surfaceState,
  })
  const up = velocity[0] * radialOut[0] + velocity[1] * radialOut[1] + velocity[2] * radialOut[2]
  const ground = body.hasTerrain ? (groundHeightBelow(body, position, time) ?? 0) : 0
  const clear = Math.max(body.atmosphereRender?.shellHeight ?? 0, highestGround(body.id))
  return {
    surface: controls.surfaceState,
    bodyId: body.id,
    orbiting: orbit.kind === 'closed' && orbit.periapsisAltitude > clear,
    away: body.parentId === null || altitude > AWAY * body.radius,
    burning: (controls.currentThrust ?? 0) > 0,
    secondsToGround:
      orbit.kind === 'impacting'
        ? fallTime(altitude - ground - (controls.groundClearance ?? 0), -up, Math.sqrt(Math.max(0, Math.hypot(...velocity) ** 2 - up ** 2)), altitude + body.radius, body.gm)
        : Infinity,
  }
}
