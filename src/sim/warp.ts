/** Available time warp rates. Shared between UI and input handling. */
export const WARP_RATES = [1, 5, 10, 50, 100, 1000, 10000, 100000] as const

/** A craft in flight below `altitude` metres is held to `rate`: near a planet, faster warp is a blur of orbits. */
const WARP_LIMITS: { altitude: number; rate: number; overGround?: boolean; lead?: number }[] = [
  // Measured from the highest ground. The lead also covers one 60 fps frame at the 1000x it slows from.
  { altitude: 10_000, rate: 10, overGround: true, lead: 10 + 1000 / 60 },
  { altitude: 200_000, rate: 1000 },
  { altitude: 1_000_000, rate: 10000 },
]

/**
 * Fastest warp allowed `altitude` metres above the ground, closing on it at `descentSpeed` m/s.
 * A limit starts early enough that, once slowed, the craft is about a second of real time from
 * its line; otherwise one fast frame could jump from deep space straight into the planet.
 */
export function maxWarpRate(altitude: number, descentSpeed: number, inFlight: boolean, highestGround = 0): number {
  const closing = Math.max(0, descentSpeed)
  const limit = inFlight
    ? WARP_LIMITS.find((l) => altitude < l.altitude + (l.overGround ? highestGround : 0) + closing * (l.lead ?? l.rate))
    : undefined
  return limit?.rate ?? WARP_RATES[WARP_RATES.length - 1]
}

export function nextWarpRate(current: number): number {
  const idx = WARP_RATES.indexOf(current as (typeof WARP_RATES)[number])
  if (idx === -1) return WARP_RATES[0]
  return WARP_RATES[Math.min(idx + 1, WARP_RATES.length - 1)]
}

export function prevWarpRate(current: number): number {
  const idx = WARP_RATES.indexOf(current as (typeof WARP_RATES)[number])
  if (idx === -1) return WARP_RATES[0]
  return WARP_RATES[Math.max(idx - 1, 0)]
}

/**
 * Fastest rate that still leaves about half a second of real time before the
 * target, so an automatic warp steps down as it closes in and ends at 1×.
 */
export function warpRateToward(remainingSeconds: number): number {
  return WARP_RATES.findLast((rate) => rate <= remainingSeconds * 2) ?? WARP_RATES[0]
}
