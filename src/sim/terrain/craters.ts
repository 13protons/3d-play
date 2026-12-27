import type { Vec3 } from './cube'

/** The most one size of crater adds or removes, per metre of its diameter. */
export const CRATER_REACH = 0.12

// Integer arithmetic only, so every machine draws the same craters.
function mix(n: number): number {
  n = Math.imul(n ^ (n >>> 16), 0x21f0aaad)
  n = Math.imul(n ^ (n >>> 15), 0x735a2d97)
  return (n ^ (n >>> 15)) >>> 0
}

/**
 * Height one size of crater adds at a point on the reference sphere (metres from the body's
 * centre). Each cube of space holds at most one crater, which never reaches outside it.
 */
export function craterHeight([x, y, z]: Vec3, radius: number, seed: number, diameter: number): number {
  const side = 1.5 * diameter
  const ix = Math.floor(x / side)
  const iy = Math.floor(y / side)
  const iz = Math.floor(z / side)
  let state = mix(mix(mix(mix(mix(seed) ^ diameter) ^ ix) ^ iy) ^ iz)
  const random = () => mix((state = (state + 0x9e3779b9) | 0)) / 2 ** 32

  if (random() >= 0.6) return 0
  const size = diameter * (0.25 + 0.25 * random())
  const h = random()
  const wear = 0.1 + 0.5 * h * h * h
  const room = 0.75 * diameter - 1.5 * size
  const cx = (ix + 0.5) * side + room * (2 * random() - 1)
  const cy = (iy + 0.5) * side + room * (2 * random() - 1)
  const cz = (iz + 0.5) * side + room * (2 * random() - 1)

  const distance = Math.sqrt(cx * cx + cy * cy + cz * cz)
  const off = Math.abs(distance - radius)
  if (off > 0.8 * size) return 0
  // The circle the sphere cuts from the crater.
  const cut = Math.sqrt(size * size - off * off)
  const scale = radius / distance
  const dx = x - cx * scale
  const dy = y - cy * scale
  const dz = z - cz * scale
  const t = Math.sqrt(dx * dx + dy * dy + dz * dz) / cut
  if (t >= 1.5) return 0
  const depth = 0.4 * cut * wear
  const rim = depth / 4
  if (t < 1) return -depth + (depth + rim) * t * t
  const out = (t - 1) / 0.5
  return rim * (1 - out * out * (3 - 2 * out))
}
