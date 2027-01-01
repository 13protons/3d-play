// Shared by CPU and GPU: the table's wind directions, each picture's frame and crop, and the blended lookup. Plain JS so the browser page loads it as is.
const RAD = Math.PI / 180
/** Direction from the craft to where the wind comes from; theta from the nose (+z), phi around. */
export const toward = (theta, phi) => [Math.sin(theta * RAD) * Math.cos(phi * RAD), Math.sin(theta * RAD) * Math.sin(phi * RAD), Math.cos(theta * RAD)]

// Rows go from the nose to 90 degrees and mirror to the tail; names give the number of views.
const grid = (near, step, around) => {
  const to90 = [...near]
  while (to90.at(-1) < 90) to90.push(Math.min(90, to90.at(-1) + step))
  return { rows: [...to90, ...to90.slice(0, -1).reverse().map((t) => 180 - t)], around }
}
export const GRIDS = {
  v158: grid([0, 5, 10, 20], 20, 30),
  v362: grid([0, 2.5, 5, 10, 20], 20, 15),
  even614: grid([0], 10, 10),
  v602: grid([0, 2.5, 5, 7.5, 10, 15, 20], 10, 15),
  v326: grid([0, 1, 2.5, 5, 7.5, 10, 15, 20], 10, 30),
  v650: grid([0, 1, 2.5, 5, 7.5, 10, 15, 20], 10, 15),
  v902: grid([0, 2.5, 5, 7.5, 10, 15, 20], 10, 10),
  v974: grid([0, 1, 2.5, 5, 7.5, 10, 15, 20], 10, 10),
  v1622: grid([0, 1, 2, 3.5, 5, 7.5, 10, 12.5, 15, 20], 5, 10),
}
/** Table directions in storage order: row by row, `360 / around` per row, one each for the two poles. */
export const gridViews = ({ rows, around }) => rows.flatMap((t) => (t % 180 ? Array.from({ length: 360 / around }, (_, k) => toward(t, k * around)) : [toward(t, 0)]))

/** Picture axes: v follows the craft's long axis, then both turn by `turn` degrees. */
export function axes(w, turn) {
  const s = Math.hypot(w[0], w[1])
  const u = s > 1e-6 ? [-w[1] / s, w[0] / s, 0] : [1, 0, 0]
  const v = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]]
  const c = Math.cos(turn * RAD), q = Math.sin(turn * RAD)
  return [u.map((x, k) => c * x + q * v[k]), v.map((x, k) => c * x - q * u[k])]
}
/** Picture of the craft from `w`: axes, size in pixels, and the pixel-grid cell of its corner. The grid is fixed in space, so cropping cannot change a result. */
export function frame(hull, w, px, turn) {
  const [u, v] = axes(w, turn)
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (let i = 0; i < hull.length; i += 3) {
    const a = hull[i], b = hull[i + 1], c = hull[i + 2], x = a * u[0] + b * u[1] + c * u[2], y = a * v[0] + b * v[1] + c * v[2]
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
  }
  const i0 = Math.floor(x0 / px), j0 = Math.floor(y0 / px)
  return { w, u, v, i0, j0, nx: Math.floor(x1 / px) - i0 + 1, ny: Math.floor(y1 / px) - j0 + 1 }
}

/** The four views around a direction as [index, weight, degrees past the view around the long axis]; a pole appears twice. */
export function nearest({ rows, around }, w) {
  const n = 360 / around, theta = Math.acos(Math.max(-1, Math.min(1, w[2]))) / RAD
  let phi = Math.atan2(w[1], w[0]) / RAD; if (phi < 0) phi += 360
  let i = 0; while (i < rows.length - 2 && rows[i + 1] <= theta) i++
  const a = (theta - rows[i]) / (rows[i + 1] - rows[i]), k = Math.floor(phi / around) % n, b = phi / around - Math.floor(phi / around)
  const last = 1 + (rows.length - 2) * n, index = (r, side) => (r === 0 ? 0 : r === rows.length - 1 ? last : 1 + (r - 1) * n + (k + side) % n)
  const turn = (r, side) => (r === 0 || r === rows.length - 1 ? 0 : (b - side) * around)
  return [[index(i, 0), (1 - a) * (1 - b), turn(i, 0)], [index(i, 1), (1 - a) * b, turn(i, 1)], [index(i + 1, 0), a * (1 - b), turn(i + 1, 0)], [index(i + 1, 1), a * b, turn(i + 1, 1)]]
}

/** Blend the four nearest views into `out` (12 numbers). `turned` first swings each view's vectors around the long axis to the asked-for side, which is exact for round craft. */
export function lookup(table, grid, w, out, turned = false) {
  out.fill(0)
  for (const [view, weight, turn] of nearest(grid, w)) {
    const at = view * 12, cs = turned ? Math.cos(turn * RAD) : 1, sn = turned ? Math.sin(turn * RAD) : 0
    for (let c = 0; c < 12; c += 3) {
      const x = table[at + c], y = table[at + c + 1]
      out[c] += weight * (cs * x - sn * y); out[c + 1] += weight * (sn * x + cs * y); out[c + 2] += weight * table[at + c + 2]
    }
  }
  return out
}
