import { advanceTo } from '../integrator/adaptive'
import { nBodyDerivativesFromGMs } from '../integrator/derivatives'
import type { Vec3 } from '../maneuverNode'

export interface EncounterBody {
  id: string
  gm: number
  radius: number
  position: Vec3
  velocity: Vec3
}

/** A full-throttle burn holding one direction, as the maneuver autopilot flies it. */
export interface EncounterBurn {
  direction: Vec3
  seconds: number
  /** N */
  thrust: number
  /** kg/s */
  massFlow: number
  /** kg at ignition */
  mass: number
}

export interface Encounter {
  bodyId: string
  /** Closest distance above the surface (m); negative means impact. */
  altitude: number
  /** Seconds after the craft's start time, or after the end of its burn. */
  seconds: number
}

const TOLERANCE = 1e-9
const MIN_STEP_SECONDS = 10

/**
 * Closest pass of a coasting craft to any of `targetIds`, using the same n-body
 * gravity as the simulation. Bodies are given as of now and first moved forward
 * by `coastSeconds`; the craft then starts from its parent-relative state, with
 * `burn` (if any) first.
 */
export function closestApproach({
  bodies,
  parentId,
  targetIds,
  craft,
  burn,
  coastSeconds,
  horizonSeconds,
}: {
  bodies: EncounterBody[]
  parentId: string
  targetIds: string[]
  craft: { position: Vec3; velocity: Vec3 }
  burn?: EncounterBurn
  coastSeconds: number
  horizonSeconds: number
}): Encounter | null {
  const parentIndex = bodies.findIndex((body) => body.id === parentId)
  const targets = bodies.flatMap((body, index) => (targetIds.includes(body.id) ? [index] : []))
  if (parentIndex < 0 || targets.length === 0) return null

  // Work relative to the parent: heliocentric magnitudes would swamp the tolerance.
  const parent = bodies[parentIndex]
  const bodyState = new Float64Array(bodies.length * 6)
  bodies.forEach((body, i) => {
    for (let k = 0; k < 3; k++) {
      bodyState[i * 6 + k] = body.position[k] - parent.position[k]
      bodyState[i * 6 + 3 + k] = body.velocity[k] - parent.velocity[k]
    }
  })
  const gms = bodies.map((body) => body.gm)
  advanceTo(bodyState, 0, coastSeconds, nBodyDerivativesFromGMs(gms), TOLERANCE)

  const craftOffset = bodies.length * 6
  const state = new Float64Array(craftOffset + 6)
  state.set(bodyState)
  for (let k = 0; k < 3; k++) {
    state[craftOffset + k] = bodyState[parentIndex * 6 + k] + craft.position[k]
    state[craftOffset + 3 + k] = bodyState[parentIndex * 6 + 3 + k] + craft.velocity[k]
  }
  const deriv = nBodyDerivativesFromGMs([...gms, 0])
  if (burn) {
    advanceTo(state, 0, burn.seconds, (time, y, dydt) => {
      deriv(time, y, dydt)
      const acceleration = burn.thrust / (burn.mass - burn.massFlow * time)
      for (let k = 0; k < 3; k++) dydt[craftOffset + 3 + k] += acceleration * burn.direction[k]
    }, TOLERANCE)
  }
  const separation = (index: number, component: 0 | 3) => Math.hypot(
    state[craftOffset + component] - state[index * 6 + component],
    state[craftOffset + component + 1] - state[index * 6 + component + 1],
    state[craftOffset + component + 2] - state[index * 6 + component + 2],
  )

  let best: Encounter | null = null
  let t = 0
  for (;;) {
    let step = horizonSeconds / 50
    for (const index of targets) {
      const distance = separation(index, 0)
      const altitude = distance - bodies[index].radius
      if (!best || altitude < best.altitude) best = { bodyId: bodies[index].id, altitude, seconds: t }
      if (altitude <= 0) return best
      // A fraction of the time to reach the target, so a pass can't be stepped over.
      step = Math.min(step, distance / Math.max(separation(index, 3), 1) / 20)
    }
    if (t >= horizonSeconds || separation(parentIndex, 0) < parent.radius) return best
    const next = Math.min(horizonSeconds, t + Math.max(step, MIN_STEP_SECONDS))
    advanceTo(state, t, next, deriv, TOLERANCE)
    t = next
  }
}
