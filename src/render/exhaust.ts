/**
 * The shape of an engine's exhaust, from the textbook formulas for an ideal gas leaving a nozzle: how wide it opens in
 * thin air, and how far apart the bright shock diamonds of a single jet stand in thick air.
 */
import type { EngineModule } from '../sim/vehicle/parts'

/** Ratio of specific heats of burned kerosene and oxygen. */
const GAMMA = 1.2
/** Mach number in the mouth of the bell. */
const EXIT_MACH = 3.2
/** Radians. In a vacuum the thin edge of the gas turns farther than this, but too little of it to see. */
const WIDEST = 0.9
/** Times the radius of the mouth. In a vacuum there is no end to it. */
const FARTHEST = 14

/** How many times its narrowest cross section a gas at this Mach number takes. */
const area = (mach: number) => ((1 + ((GAMMA - 1) / 2) * mach * mach) / ((GAMMA + 1) / 2)) ** ((GAMMA + 1) / (2 * (GAMMA - 1))) / mach
/** How far a gas turns outward as it speeds up from Mach 1 to this (Prandtl-Meyer), radians. */
function turn(mach: number): number {
  const k = Math.sqrt((GAMMA + 1) / (GAMMA - 1))
  const m = Math.sqrt(mach * mach - 1)
  return k * Math.atan(m / k) - Math.atan(m)
}
const pressureDrop = (mach: number) => (1 + ((GAMMA - 1) / 2) * mach * mach) ** (GAMMA / (GAMMA - 1))

export interface Exhaust {
  /** Tangent of the angle at which the gas leaves the edge of the bell; below 0 where the air squeezes it. */
  spread: number
  /** Radius that it settles to, in radii of the mouth. */
  farRadius: number
  /** From one shock diamond to the next, in radii of the mouth. */
  diamondGap: number
  /** 0 to 1. None where the gas comes out at just the pressure of the air, and none without air. */
  diamonds: number
}

/** `air`: pressure as a share of that at sea level. */
export function exhaustOf({ maxThrust, thrustSeaLevel = maxThrust * 0.88 }: Pick<EngineModule, 'maxThrust' | 'thrustSeaLevel'>, throttle: number, air: number): Exhaust {
  // What the air takes off the thrust is its pressure on the mouth, which tells the pressure of the gas there.
  const mouthPressure = (throttle * maxThrust) / (Math.max(maxThrust - thrustSeaLevel, maxThrust * 0.01) * (1 + GAMMA * EXIT_MACH ** 2))
  const drop = (mouthPressure * pressureDrop(EXIT_MACH)) / Math.max(air, 1e-6)
  const mach = Math.sqrt(Math.max(1.05, (2 / (GAMMA - 1)) * (drop ** ((GAMMA - 1) / GAMMA) - 1)))
  const farRadius = Math.sqrt(area(mach) / area(EXIT_MACH))
  const mismatch = Math.abs(Math.log(mouthPressure / Math.max(air, 1e-6)))
  return {
    spread: Math.tan(Math.min(WIDEST, turn(mach) - turn(EXIT_MACH))),
    farRadius: Math.min(FARTHEST, farRadius),
    // Prandtl and Pack.
    diamondGap: 1.306 * 2 * farRadius * Math.sqrt(mach * mach - 1),
    diamonds: Math.min(1, mismatch / 0.4) * Math.min(1, air / 0.15),
  }
}
