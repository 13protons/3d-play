import { timeAtAnomaly, type ManeuverState } from '../maneuverNode'
import { stateToElements, type OrbitalElements } from './kepler'

/** Pass altitude (m) if the burn is centred on `time` with `deltaV` m/s prograde; <= 0 is an impact. */
export type PassAltitude = (time: number, deltaV: number) => number

/** Speed gain (m/s) from a circular orbit of radius `from` onto an ellipse that just reaches `to`. */
export function hohmannDeltaV(mu: number, from: number, to: number): number {
  return Math.sqrt(mu * (2 / from - 2 / (from + to))) - Math.sqrt(mu / from)
}

const SAMPLES = 36
const DELTA_V_STEP = 5
const MAX_DELTA_V_STEPS = 12

/**
 * When to burn within one orbit starting at `from`, and how hard, to pass about `aimAltitude`
 * above the target. Starts at `deltaV` and adds a little until the target can be reached.
 * Prefers the side of the window where burning late passes higher instead of crashing. If
 * nothing gets that close, returns the closest pass found.
 */
export function findTransfer({ passAltitude, from, period, deltaV, aimAltitude }: {
  passAltitude: PassAltitude
  from: number
  period: number
  deltaV: number
  aimAltitude: number
}): { time: number; deltaV: number } {
  const step = period / SAMPLES
  let best = { time: from, deltaV, altitude: Infinity }
  const sample = (time: number, dv: number) => {
    const altitude = passAltitude(time, dv)
    if (altitude < best.altitude) best = { time, deltaV: dv, altitude }
    return altitude
  }
  for (let i = 0; i < SAMPLES; i++) sample(from + i * step, deltaV)

  for (let i = 0; i <= MAX_DELTA_V_STEPS && best.altitude > aimAltitude; i++) {
    const dv = deltaV + i * DELTA_V_STEP
    let low = Math.max(from, best.time - step)
    let high = best.time + step
    while (high - low > 0.5 && best.altitude > 0) {
      const third = (high - low) / 3
      if (sample(low + third, dv) < sample(high - third, dv)) high -= third
      else low += third
    }
  }
  if (best.altitude > 0) return { time: best.time, deltaV: best.deltaV }

  let hit = best.time
  let clear = hit + 1
  while (passAltitude(clear, best.deltaV) < aimAltitude && clear < hit + period) clear += clear - hit
  while (clear - hit > 0.05) {
    const middle = (hit + clear) / 2
    if (passAltitude(middle, best.deltaV) < aimAltitude) hit = middle
    else clear = middle
  }
  return { time: clear, deltaV: best.deltaV }
}

/**
 * The burn that turns a flyby into a circular orbit at its lowest point, given the
 * craft's state somewhere near that point at `time`. `deltaV` is prograde, so negative.
 */
export function captureBurn(near: ManeuverState, time: number, mu: number): { elements: OrbitalElements; time: number; deltaV: number } {
  const elements = stateToElements(near.position, near.velocity, mu)
  const lowest = elements.a * (1 - elements.e)
  return {
    elements,
    time: timeAtAnomaly(elements, time, 0) ?? time,
    deltaV: Math.sqrt(mu / lowest) - Math.sqrt((mu * (1 + elements.e)) / lowest),
  }
}
