/** Metres. Nearer, it is plain to see; farther, it is no longer around. */
const NEAREST = 50
const FARTHEST = 10_000

/** In steps that can be read while it flies off: '320 m', '4.1 km'; nothing where there is to be no label. */
export function labelDistance(metres: number): string | null {
  if (metres < NEAREST || metres > FARTHEST) return null
  return metres < 1000 ? `${Math.round(metres / 10) * 10} m` : `${(metres / 1000).toFixed(1)} km`
}
