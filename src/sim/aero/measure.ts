/** Measures a craft for table.ts from pictures of it, one per view, on the processor. */
import type { Vec3 } from '../vehicle/mat3'
import { COLUMNS, VIEWS } from './table'

/** Metres per pixel, at most. */
const PIXEL = 0.05
/** Pixels along a craft's longest side, at least: with 20, the twist is up to 6% off; with 100, under 1%. */
const FEWEST = 100

/** Metres per pixel for a craft, finer for one under 5 m. */
export function pixelFor(corners: Float32Array): number {
  const sides = [0, 1, 2].map((axis) => {
    let [low, high] = [Infinity, -Infinity]
    for (let i = axis; i < corners.length; i += 3) [low, high] = [Math.min(low, corners[i]), Math.max(high, corners[i])]
    return high - low
  })
  // A craft without any size would have pixels without any.
  return Math.min(PIXEL, Math.max(...sides) / FEWEST) || PIXEL
}

/** Turns the pictures a little, or long straight edges would run along the pixels and be seen all or not at all. */
const TURN = (7 * Math.PI) / 180

/** A picture's place: its right and up in the body frame, and the pixels it covers of a grid around the body origin. */
export interface Frame {
  right: Vec3
  up: Vec3
  left: number
  bottom: number
  width: number
  height: number
}

/** The picture of `corners` (x, y, z, and so on) seen from `wind`, cropped to them. */
export function frameOf(corners: Float32Array, wind: Vec3, pixel: number): Frame {
  const flat = Math.hypot(wind[0], wind[1])
  const u: Vec3 = flat > 1e-6 ? [-wind[1] / flat, wind[0] / flat, 0] : [1, 0, 0]
  const v: Vec3 = [wind[1] * u[2] - wind[2] * u[1], wind[2] * u[0] - wind[0] * u[2], wind[0] * u[1] - wind[1] * u[0]]
  const [cos, sin] = [Math.cos(TURN), Math.sin(TURN)]
  const right = u.map((value, k) => cos * value + sin * v[k]) as Vec3
  const up = v.map((value, k) => cos * value - sin * u[k]) as Vec3
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity]
  for (let i = 0; i < corners.length; i += 3) {
    const x = corners[i] * right[0] + corners[i + 1] * right[1] + corners[i + 2] * right[2]
    const y = corners[i] * up[0] + corners[i + 1] * up[1] + corners[i + 2] * up[2]
    x0 = Math.min(x0, x)
    x1 = Math.max(x1, x)
    y0 = Math.min(y0, y)
    y1 = Math.max(y1, y)
  }
  const [left, bottom] = [Math.floor(x0 / pixel), Math.floor(y0 / pixel)]
  return { right, up, left, bottom, width: Math.floor(x1 / pixel) - left + 1, height: Math.floor(y1 / pixel) - bottom + 1 }
}

/** The view that looks from exactly the other side. */
export const OPPOSITE = VIEWS.map((view) => {
  let [best, found] = [Infinity, 0]
  VIEWS.forEach((other, i) => {
    const off = Math.hypot(view[0] + other[0], view[1] + other[1], view[2] + other[2])
    if (off < best) [best, found] = [off, i]
  })
  return found
})

/** `triangles` holds nine numbers each: three corners in the body frame, in metres. */
export function measure(triangles: Float32Array, pixel = pixelFor(triangles)): Float32Array<ArrayBuffer> {
  const table = new Float32Array(VIEWS.length * COLUMNS)
  const normals = new Float64Array(triangles.length / 3)
  for (let t = 0; t < triangles.length; t += 9) {
    const [a, b, c] = [0, 1, 2].map((k) => triangles[t + 3 + k] - triangles[t + k])
    const [d, e, f] = [0, 1, 2].map((k) => triangles[t + 6 + k] - triangles[t + k])
    const normal = [b * f - c * e, c * d - a * f, a * e - b * d]
    const length = Math.hypot(...normal) || 1
    normal.forEach((value, k) => { normals[t / 3 + k] = value / length })
  }
  VIEWS.forEach((wind, view) => {
    if (!triangles.length) return
    const frame = frameOf(triangles, wind, pixel)
    const { ids, depths } = draw(triangles, wind, frame, pixel)
    const { right, up, left, bottom, width } = frame
    const [facing, behind] = [view * COLUMNS, OPPOSITE[view] * COLUMNS + 6]
    const area = pixel * pixel
    // Reused, as there are millions of pixels.
    const way = new Float64Array(6)
    for (let i = 0; i < ids.length; i++) {
      if (!ids[i]) continue
      const from = (ids[i] - 1) * 3
      const side = Math.sign(normals[from] * wind[0] + normals[from + 1] * wind[1] + normals[from + 2] * wind[2])
      const x = side * normals[from]
      const y = side * normals[from + 1]
      const z = side * normals[from + 2]
      const cos = x * wind[0] + y * wind[1] + z * wind[2]
      const across = (left + (i % width) + 0.5) * pixel
      const along = (bottom + Math.floor(i / width) + 0.5) * pixel
      const rx = right[0] * across + up[0] * along + wind[0] * depths[i]
      const ry = right[1] * across + up[1] * along + wind[1] * depths[i]
      const rz = right[2] * across + up[2] * along + wind[2] * depths[i]
      way[0] = x
      way[1] = y
      way[2] = z
      way[3] = ry * z - rz * y
      way[4] = rz * x - rx * z
      way[5] = rx * y - ry * x
      for (let k = 0; k < 6; k++) {
        // Pressure goes with cos², and a pixel covers 1/cos of its area on the craft.
        table[facing + k] -= 2 * area * cos * way[k]
        // The surface nearest here is the one in shelter when the wind comes from the other side, and is sucked at.
        table[behind + k] += area * way[k]
        // Turning moves the surface against the air by spin · (place × normal).
        for (let axis = 0; axis < 3; axis++) table[facing + 12 + 6 * axis + k] -= 4 * area * way[k] * way[3 + axis]
      }
      table[facing + 30] -= 2 * area * cos * ry * z
      table[facing + 31] += 2 * area * cos * rx * z
      table[behind + 26] += area * ry * z
      table[behind + 27] -= area * rx * z
    }
  })
  return table
}

/** The nearest triangle at each pixel, counted from 1, and how far towards the wind it lies. */
function draw(triangles: Float32Array, wind: Vec3, { right, up, left, bottom, width, height }: Frame, pixel: number) {
  const ids = new Uint32Array(width * height)
  const depths = new Float32Array(width * height).fill(-Infinity)
  const [X, Y, Z] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  for (let t = 0; t < triangles.length; t += 9) {
    for (let k = 0; k < 3; k++) {
      const [a, b, c] = [triangles[t + k * 3], triangles[t + k * 3 + 1], triangles[t + k * 3 + 2]]
      X[k] = (a * right[0] + b * right[1] + c * right[2]) / pixel - left
      Y[k] = (a * up[0] + b * up[1] + c * up[2]) / pixel - bottom
      Z[k] = a * wind[0] + b * wind[1] + c * wind[2]
    }
    const twice = (X[1] - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (Y[1] - Y[0])
    if (twice === 0) continue
    const [lowest, highest] = [Math.min(...Z), Math.max(...Z)]
    const alongX = ((Z[1] - Z[0]) * (Y[2] - Y[0]) - (Z[2] - Z[0]) * (Y[1] - Y[0])) / twice
    const alongY = ((Z[2] - Z[0]) * (X[1] - X[0]) - (Z[1] - Z[0]) * (X[2] - X[0])) / twice
    const until = Math.min(height, Math.ceil(Math.max(...Y) - 0.5))
    for (let y = Math.max(0, Math.ceil(Math.min(...Y) - 0.5)); y < until; y++) {
      let [from, to] = [Infinity, -Infinity]
      for (let k = 0; k < 3; k++) {
        // Always from the lower end, so that two triangles find their shared edge at the same place.
        const other = (k + 1) % 3
        const [p, q] = Y[k] > Y[other] || (Y[k] === Y[other] && X[k] > X[other]) ? [other, k] : [k, other]
        if (Y[p] > y + 0.5 || y + 0.5 >= Y[q]) continue
        const x = X[p] + ((y + 0.5 - Y[p]) * (X[q] - X[p])) / (Y[q] - Y[p])
        from = Math.min(from, x)
        to = Math.max(to, x)
      }
      const end = Math.min(width, Math.ceil(to - 0.5))
      for (let x = Math.max(0, Math.ceil(from - 0.5)); x < end; x++) {
        // Kept within the triangle, as one seen edge on has a huge slope.
        const depth = Math.min(highest, Math.max(lowest, Z[0] + (x + 0.5 - X[0]) * alongX + (y + 0.5 - Y[0]) * alongY))
        const i = y * width + x
        if (depth > depths[i]) [depths[i], ids[i]] = [depth, t / 9 + 1]
      }
    }
  }
  return { ids, depths }
}
