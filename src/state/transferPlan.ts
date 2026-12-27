import { evaluateCurve, evaluateCurveVelocity } from '../sim/curves'
import {
  anomalyAtTime,
  applyManeuverDeltaV,
  maneuverBurnDirection,
  stateAtAnomaly,
  type ManeuverNode,
  type Vec3,
} from '../sim/maneuverNode'
import { closestApproach, type Encounter } from '../sim/orbital/encounter'
import { stateToElements } from '../sim/orbital/kepler'
import { captureBurn, findTransfer, hohmannDeltaV } from '../sim/orbital/transfer'
import { burnTimeForDeltaV, massFlowRate } from '../sim/vehicle/thrust'
import { useManeuverStore } from './maneuver'
import { useTrajectoriesStore } from './trajectories'

// shortcut: looks 30 days ahead at most, raise it when flying between planets.
const HORIZON_SECONDS = 30 * 86400
/** Real-time margin before the burn for the craft to swing onto its heading. */
export const BURN_LEAD_SECONDS = 30
/** Low enough to enter orbit from, high enough to survive lighting the engine a second or two late. */
const AIM_ALTITUDE = 300_000

function bodyStates(now: number) {
  const { bodies, curves } = useTrajectoriesStore.getState()
  return Object.values(bodies).flatMap((body) => {
    const curve = curves[body.id]
    if (!curve) return []
    return [{ id: body.id, gm: body.gm, radius: body.radius, soiRadius: body.soiRadius, position: evaluateCurve(curve, now), velocity: evaluateCurveVelocity(curve, now) }]
  })
}

function moonsOf(parentId: string) {
  return Object.values(useTrajectoriesStore.getState().bodies).filter((body) => body.parentId === parentId)
}

/** The bodies that shape a trip from `parentId` to one of its moons; the rest pull on all of them almost equally. */
function bodyStatesAround(parentId: string, now: number) {
  const { bodies } = useTrajectoriesStore.getState()
  const ids = new Set(moonsOf(parentId).map((body) => body.id))
  for (let id: string | null | undefined = parentId; id; id = bodies[id]?.parentId) ids.add(id)
  return bodyStates(now).filter((body) => ids.has(body.id))
}

/**
 * Closest pass to a moon (or planet) of the current reference body if the node
 * is flown as planned. Bodies are read at call time, so call once per node edit.
 */
export function plannedEncounter(node: ManeuverNode, maxHorizon = HORIZON_SECONDS): Encounter | null {
  const { vehicles, vehicleControls, getSimTime } = useTrajectoriesStore.getState()
  const parentId = vehicles[node.vesselId]?.parentId
  const now = getSimTime()
  const anomaly = anomalyAtTime(node.referenceElements, node.referenceSimTime, node.simTime)
  if (!parentId || anomaly === null) return null
  const atNode = stateAtAnomaly(node.referenceElements, anomaly)
  const velocity = applyManeuverDeltaV(atNode, node.deltaV)
  const after = stateToElements(atNode.position, velocity, node.referenceElements.mu)
  // A long burn misses by thousands of km if treated as instant, so fly it: half on each side of the node.
  const { mass = 0, maxThrust = 0, isp = 0 } = vehicleControls[node.vesselId] ?? {}
  const direction = maneuverBurnDirection(node)
  const { prograde, normal, radial } = node.deltaV
  const seconds = burnTimeForDeltaV(Math.hypot(prograde, normal, radial), maxThrust, isp, mass)
  const startTime = node.simTime - seconds / 2
  const startAnomaly = anomalyAtTime(node.referenceElements, node.referenceSimTime, startTime)
  const burning = direction !== null && startAnomaly !== null && Number.isFinite(seconds)
  const period = after.e < 1 ? 2 * Math.PI * Math.sqrt(after.a ** 3 / after.mu) : Infinity
  return closestApproach({
    bodies: bodyStatesAround(parentId, now),
    parentId,
    targetIds: moonsOf(parentId).map((body) => body.id),
    craft: burning ? stateAtAnomaly(node.referenceElements, startAnomaly) : { position: atNode.position, velocity },
    burn: burning ? { direction, seconds, thrust: maxThrust, massFlow: massFlowRate(maxThrust, isp, 1), mass } : undefined,
    coastSeconds: Math.max(0, (burning ? startTime : node.simTime) - now),
    horizonSeconds: Math.min(period, maxHorizon),
  })
}

/** The craft's orbit right now. Read from its motion, since the drawn orbit only updates in the orbital view. */
function currentOrbit(vesselId: string) {
  const { bodies, curves, vehicles, vehicleControls, getSimTime } = useTrajectoriesStore.getState()
  const parentId = vehicles[vesselId]?.parentId
  if (!curves[vesselId] || !curves[parentId] || vehicleControls[vesselId]?.surfaceState !== 'flying') return null
  const now = getSimTime()
  const [p, pp] = [evaluateCurve(curves[vesselId], now), evaluateCurve(curves[parentId], now)]
  const [v, pv] = [evaluateCurveVelocity(curves[vesselId], now), evaluateCurveVelocity(curves[parentId], now)]
  const position: Vec3 = [p[0] - pp[0], p[1] - pp[1], p[2] - pp[2]]
  const velocity: Vec3 = [v[0] - pv[0], v[1] - pv[1], v[2] - pv[2]]
  const elements = stateToElements(position, velocity, bodies[parentId].gm)
  const moons = moonsOf(parentId).flatMap((body) => {
    if (!curves[body.id]) return []
    const m = evaluateCurve(curves[body.id], now)
    return [{ id: body.id, name: body.name, gm: body.gm, distance: Math.hypot(m[0] - pp[0], m[1] - pp[1], m[2] - pp[2]) }]
  })
  return {
    parentId,
    now,
    position,
    velocity,
    elements,
    moons,
    highest: elements.e < 1 ? elements.a * (1 + elements.e) : Infinity,
    period: elements.e < 1 ? 2 * Math.PI * Math.sqrt(elements.a ** 3 / elements.mu) : Infinity,
  }
}

/**
 * Closest pass if the craft just keeps coasting: to a moon its path leads out to, or to the
 * body it is at when the path leads away from there. Null in a closed orbit.
 */
export function coastingEncounter(vesselId: string): Encounter | null {
  const orbit = currentOrbit(vesselId)
  if (!orbit) return null
  const parent = useTrajectoriesStore.getState().bodies[orbit.parentId]
  let targets: { id: string }[] = orbit.moons.filter((moon) => orbit.highest > moon.distance / 2)
  if (targets.length === 0 && orbit.highest > (parent.soiRadius ?? Infinity)) targets = [parent]
  if (targets.length === 0) return null
  return closestApproach({
    bodies: bodyStates(orbit.now),
    parentId: orbit.parentId,
    targetIds: targets.map((moon) => moon.id),
    craft: { position: orbit.position, velocity: orbit.velocity },
    coastSeconds: 0,
    horizonSeconds: Math.min(orbit.period, HORIZON_SECONDS),
  })
}

/** Sets the craft's node to the burn that turns the flyby it is on into an orbit. */
export function planCapture(vesselId: string, { flyby, seconds }: Encounter): void {
  const { bodies, vehicles, getSimTime } = useTrajectoriesStore.getState()
  const parent = bodies[vehicles[vesselId]?.parentId]
  if (!flyby || !parent) return
  const near = getSimTime() + seconds
  const burn = captureBurn(flyby.closest, near, parent.gm)
  useManeuverStore.getState().setNode({
    id: `${vesselId}-node`,
    vesselId,
    simTime: burn.time,
    deltaV: { prograde: burn.deltaV, normal: 0, radial: 0 },
    referenceElements: burn.elements,
    referenceSimTime: near,
  })
}

type Orbit = NonNullable<ReturnType<typeof currentOrbit>>

/** The moon a transfer can be planned to: the heaviest one well above the craft's orbit. */
function targetFrom(orbit: Orbit | null) {
  return orbit?.moons.sort((a, b) => b.gm - a.gm).find((moon) => moon.distance > 2 * orbit.highest) ?? null
}

export function transferTarget(vesselId: string): { name: string } | null {
  return targetFrom(currentOrbit(vesselId))
}

/** Sets the craft's node to the next transfer window: the burn within one orbit that reaches the moon. */
export function planTransfer(vesselId: string): void {
  const orbit = currentOrbit(vesselId)
  const target = targetFrom(orbit)
  if (!orbit || !target) return
  const { elements, now, period } = orbit
  const { mass = 0, maxThrust = 0, isp = 0 } = useTrajectoriesStore.getState().vehicleControls[vesselId] ?? {}
  const deltaV = hohmannDeltaV(elements.mu, elements.a, target.distance)
  const burnSeconds = burnTimeForDeltaV(deltaV, maxThrust, isp, mass)
  const nodeAt = (time: number, prograde: number): ManeuverNode => ({
    id: `${vesselId}-node`,
    vesselId,
    simTime: time,
    deltaV: { prograde, normal: 0, radial: 0 },
    referenceElements: elements,
    referenceSimTime: now,
  })
  // Look only a little past the trip out, or the pass found could be on the way back.
  const tripSeconds = Math.PI * Math.sqrt(((elements.a + target.distance) / 2) ** 3 / elements.mu)
  const plan = findTransfer({
    passAltitude: (time, dv) => plannedEncounter(nodeAt(time, dv), 1.2 * tripSeconds)?.altitude ?? Infinity,
    // Room to warp there and line up.
    from: now + 2 * BURN_LEAD_SECONDS + (Number.isFinite(burnSeconds) ? burnSeconds / 2 : 0),
    period,
    deltaV,
    aimAltitude: AIM_ALTITUDE,
  })
  useManeuverStore.getState().setNode(nodeAt(plan.time, plan.deltaV))
}
