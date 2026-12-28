import { advanceTo, type DerivFn } from '../integrator/adaptive'
import { toBodyFixed, type BodySpin } from './bodyFrame'
import type { Vec3 } from './cube'

/** Relative error per step: millimetres at a moon's radius. */
const TOLERANCE = 1e-9

/**
 * Where a craft will be over the next `seconds`, to load ground before it arrives.
 * Inputs are relative to the body and not rotating; `acceleration` is thrust, held as it is.
 * Points are body-fixed, each at its own time, ending early once the path is down at `stopRadius`.
 */
export function predictPath({ position, velocity, acceleration, gm, spin, time, seconds, steps, stopRadius }: {
  position: Vec3
  velocity: Vec3
  acceleration: Vec3
  gm: number
  spin: BodySpin
  time: number
  seconds: number
  steps: number
  stopRadius: number
}): { position: Vec3; secondsAhead: number }[] {
  const gravityAndThrust: DerivFn = (_t, y, dydt) => {
    // Held finite below the lowest ground, or a long step would grind through the centre.
    const r = Math.max(Math.hypot(y[0], y[1], y[2]), stopRadius)
    for (let i = 0; i < 3; i++) {
      dydt[i] = y[i + 3]
      dydt[i + 3] = acceleration[i] - (gm * y[i]) / (r * r * r)
    }
  }
  const state = Float64Array.of(...position, ...velocity)
  const point = (secondsAhead: number) => ({
    position: toBodyFixed([state[0], state[1], state[2]], spin, time + secondsAhead),
    secondsAhead,
  })

  const path = [point(0)]
  let radius = Math.hypot(...position)
  for (let step = 1; step <= steps; step++) {
    const secondsAhead = (seconds * step) / steps
    advanceTo(state, path[step - 1].secondsAhead, secondsAhead, gravityAndThrust, TOLERANCE)
    path.push(point(secondsAhead))
    const previous = radius
    radius = Math.hypot(state[0], state[1], state[2])
    // Only on the way down: a craft climbing out of the lowest ground still has a path.
    if (radius <= stopRadius && radius <= previous) break
  }
  return path
}
