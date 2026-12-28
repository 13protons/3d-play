import { mix } from './craters'
import type { Grid } from './craters'
import type { Vec3 } from './cube'

/** The most one size of roughness raises or digs, per metre of its cubes' side. */
export const ROUGHNESS = 0.025
/**
 * The most its height changes per metre. Take the smooth weights as chances to draw each corner of a cube:
 * the variance of the draw is at most (ROUGHNESS × side)², and the slope squared at most 12 / side² times
 * that variance. √12 is 3.464; the rest is room for rounding.
 */
export const ROUGHNESS_SLOPE = 3.47 * ROUGHNESS

const smooth = (t: number) => t * t * (3 - 2 * t)

/**
 * The height one size of roughness adds at a point (metres from the body's centre): a random one at
 * each corner of the grid's cubes, and a smooth mix of the nearest eight in between.
 */
export function roughnessOf({ turn: m, shift, side, seed }: Grid): (point: Vec3) => number {
  // The cube read last, as the points of a tile lie many to a cube.
  let ix = NaN
  let iy = NaN
  let iz = NaN
  const c = new Float64Array(8)
  return ([px, py, pz]) => {
    const x = (m[0] * px + m[1] * py + m[2] * pz + shift) / side
    const y = (m[3] * px + m[4] * py + m[5] * pz + shift) / side
    const z = (m[6] * px + m[7] * py + m[8] * pz + shift) / side
    if (Math.floor(x) !== ix || Math.floor(y) !== iy || Math.floor(z) !== iz) {
      ix = Math.floor(x)
      iy = Math.floor(y)
      iz = Math.floor(z)
      for (let i = 0; i < 8; i++) {
        const random = mix(mix(mix(seed ^ (ix + (i & 1))) ^ (iy + ((i >> 1) & 1))) ^ (iz + (i >> 2)))
        c[i] = ROUGHNESS * side * (random / 2 ** 31 - 1)
      }
    }
    const s = smooth(x - ix)
    const t = smooth(y - iy)
    const u = smooth(z - iz)
    return (1 - u) * ((1 - t) * ((1 - s) * c[0] + s * c[1]) + t * ((1 - s) * c[2] + s * c[3])) +
      u * ((1 - t) * ((1 - s) * c[4] + s * c[5]) + t * ((1 - s) * c[6] + s * c[7]))
  }
}
