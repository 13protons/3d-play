import { advanceTo } from '../integrator/adaptive'
import { nBodyDerivativesFromGMs } from '../integrator/derivatives'
import type { Vec3 } from '../maneuverNode'

export interface EncounterBody {
  id: string
  gm: number
  radius: number
  position: Vec3
  velocity: Vec3
  /** Sphere-of-influence radius (m), where this body's gravity takes over. */
  soiRadius?: number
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

/** A path that goes through a body's sphere of influence. */
export interface Flyby {
  /** Body the craft starts out orbiting; `points`, `meeting` and `after` are relative to it. */
  parentId: string
  /** From the start of the search until the craft leaves the sphere of influence, or hits. */
  points: Vec3[]
  /** Index in `points` where the craft goes inside; 0 if it starts there. */
  entry: number
  /** Counted like `Encounter.seconds`. Null when the path hits, or is still inside at the end of the search. */
  exitSeconds: number | null
  /** Craft relative to the body it passes, at the closest point. */
  closest: { position: Vec3; velocity: Vec3 }
  /** Where the passed body is at that moment. */
  meeting: Vec3
  /** Craft just after leaving: the orbit the pass throws it into. */
  after: { position: Vec3; velocity: Vec3 } | null
}

export interface Encounter {
  bodyId: string
  /** Closest distance above the surface (m); negative means impact. */
  altitude: number
  /** Seconds after the craft's start time, or after the end of its burn. */
  seconds: number
  /** Present when the pass goes inside the body's sphere of influence. */
  flyby?: Flyby
}

const TOLERANCE = 1e-9
const MIN_STEP_SECONDS = 10

/**
 * Closest pass of a coasting craft to any of `targetIds`, using the same n-body
 * gravity as the simulation. Bodies are given as of now and first moved forward
 * by `coastSeconds`; the craft then starts from its parent-relative state, with
 * `burn` (if any) first. The search ends when the craft hits something or has
 * been through a target's sphere of influence.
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

  /** One object's position (0) or velocity (3) relative to another's, by offset into the state. */
  const relative = (from: number, to: number, component: 0 | 3): Vec3 => [
    state[from + component] - state[to + component],
    state[from + component + 1] - state[to + component + 1],
    state[from + component + 2] - state[to + component + 2],
  ]

  const parentOffset = parentIndex * 6
  const points: Vec3[] = []
  let best: Encounter | null = null
  let visit = null as { index: number; flyby: Flyby } | null
  const previous = new Map<number, { distance: number; seconds: number }>()
  let t = 0
  for (;;) {
    const position = relative(craftOffset, parentOffset, 0)
    points.push(position)
    // Also a fraction of the time scale around the parent, so the drawn path curves smoothly there.
    let step = Math.min(horizonSeconds / 50, separation(parentIndex, 0) / Math.max(separation(parentIndex, 3), 1) / 20)
    for (const index of targets) {
      const distance = separation(index, 0)
      const { radius, soiRadius = 0 } = bodies[index]
      const altitude = distance - radius
      const last = previous.get(index)
      previous.set(index, { distance, seconds: t })
      // Where the last step crossed a boundary, so the path changes exactly on it.
      const crossing = (boundary: number) => {
        const before = points[points.length - 2]
        if (!last || !before) return { position, seconds: t }
        const f = (boundary - last.distance) / (distance - last.distance)
        return {
          position: position.map((value, k) => before[k] + f * (value - before[k])) as Vec3,
          seconds: last.seconds + f * (t - last.seconds),
        }
      }
      const closest = () => ({
        closest: { position: relative(craftOffset, index * 6, 0), velocity: relative(craftOffset, index * 6, 3) },
        meeting: relative(index * 6, parentOffset, 0),
      })
      if (visit?.index === index && distance > soiRadius) {
        const exit = crossing(soiRadius)
        points[points.length - 1] = exit.position
        visit.flyby.exitSeconds = exit.seconds
        visit.flyby.after = { position, velocity: relative(craftOffset, parentOffset, 3) }
        return best
      }
      if (!visit && distance <= soiRadius) {
        if (last) points.splice(-1, 0, crossing(soiRadius).position)
        visit = { index, flyby: { parentId, points, entry: Math.max(0, points.length - 2), exitSeconds: null, after: null, ...closest() } }
      }
      const flyby = visit?.index === index ? visit.flyby : undefined
      if (!best || altitude < best.altitude) {
        best = { bodyId: bodies[index].id, altitude, seconds: t, ...(flyby && { flyby }) }
        if (flyby) Object.assign(flyby, closest())
      }
      if (altitude <= 0) {
        points[points.length - 1] = crossing(radius).position
        return best
      }
      // A fraction of the time to reach the target, so a pass can't be stepped over.
      step = Math.min(step, distance / Math.max(separation(index, 3), 1) / 20)
    }
    if (t >= horizonSeconds || separation(parentIndex, 0) < parent.radius) return best
    const next = Math.min(horizonSeconds, t + Math.max(step, MIN_STEP_SECONDS))
    advanceTo(state, t, next, deriv, TOLERANCE)
    t = next
  }
}
