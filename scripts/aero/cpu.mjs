// The force table on the CPU, the yardstick for the GPU one: measure(craft, directions, pixelMetres) gives 12 numbers per direction.
import { frame } from './views.js'

/** Unit normals, one per triangle. */
export function normals(tri) {
  const n = new Float64Array(tri.length / 3)
  for (let i = 0; i < tri.length; i += 9) {
    const a = tri[i + 3] - tri[i], b = tri[i + 4] - tri[i + 1], c = tri[i + 5] - tri[i + 2], d = tri[i + 6] - tri[i], e = tri[i + 7] - tri[i + 1], f = tri[i + 8] - tri[i + 2]
    const x = b * f - c * e, y = c * d - a * f, z = a * e - b * d, l = Math.hypot(x, y, z) || 1, o = i / 3
    n[o] = x / l; n[o + 1] = y / l; n[o + 2] = z / l
  }
  return n
}

/** Nearest and farthest surface at each pixel: triangle number + 1 and depth toward the wind. */
export function draw({ tri, hull }, w, px, turn, crop = true) {
  const f = frame(hull, w, px, turn)
  if (!crop) { const R = Math.max(...Array.from({ length: hull.length / 3 }, (_, i) => Math.hypot(hull[i * 3], hull[i * 3 + 1], hull[i * 3 + 2]))); f.i0 = f.j0 = -Math.ceil(R / px); f.nx = f.ny = -2 * f.i0 }
  const { u, v, nx, ny } = f, N = nx * ny
  const near = new Uint32Array(N), far = new Uint32Array(N), zn = new Float32Array(N).fill(-Infinity), zf = new Float32Array(N).fill(Infinity)
  const X = [0, 0, 0], Y = [0, 0, 0], Z = [0, 0, 0]
  for (let t = 0; t < tri.length; t += 9) {
    for (let k = 0; k < 3; k++) {
      const a = tri[t + k * 3], b = tri[t + k * 3 + 1], c = tri[t + k * 3 + 2]
      X[k] = (a * u[0] + b * u[1] + c * u[2]) / px - f.i0; Y[k] = (a * v[0] + b * v[1] + c * v[2]) / px - f.j0; Z[k] = a * w[0] + b * w[1] + c * w[2]
    }
    const A = (X[1] - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (Y[1] - Y[0]); if (A === 0) continue
    const gx = ((Z[1] - Z[0]) * (Y[2] - Y[0]) - (Z[2] - Z[0]) * (Y[1] - Y[0])) / A, gy = ((Z[2] - Z[0]) * (X[1] - X[0]) - (Z[1] - Z[0]) * (X[2] - X[0])) / A
    const lo = Math.min(Z[0], Z[1], Z[2]), hi = Math.max(Z[0], Z[1], Z[2])
    const y0 = Math.max(0, Math.ceil(Math.min(Y[0], Y[1], Y[2]) - 0.5)), y1 = Math.min(ny, Math.ceil(Math.max(Y[0], Y[1], Y[2]) - 0.5)), id = t / 9 + 1
    for (let y = y0; y < y1; y++) {
      const py = y + 0.5; let l = Infinity, r = -Infinity
      for (let e = 0; e < 3; e++) {
        let p = e, q = (e + 1) % 3; if (Y[p] > Y[q] || (Y[p] === Y[q] && X[p] > X[q])) { p = q; q = e }
        if (Y[p] <= py && py < Y[q]) { const x = X[p] + (py - Y[p]) * (X[q] - X[p]) / (Y[q] - Y[p]); if (x < l) l = x; if (x > r) r = x }
      }
      const x0 = Math.max(0, Math.ceil(l - 0.5)), x1 = Math.min(nx, Math.ceil(r - 0.5)), row = y * nx, base = Z[0] + (py - Y[0]) * gy + (0.5 - X[0]) * gx
      for (let x = x0; x < x1; x++) {
        // Clamped because a sliver seen edge-on has a huge depth slope.
        const d = Math.min(hi, Math.max(lo, base + x * gx)), i = row + x
        if (d > zn[i]) { zn[i] = d; near[i] = id }
        if (d < zf[i]) { zf[i] = d; far[i] = id }
      }
    }
  }
  return { ...f, near, far, zn, zf }
}

/**
 * Per direction: windward push, windward twist, sheltered push, sheltered twist, about craft.com, as multiples of dynamic pressure.
 * Windward pressure is 2cos^2 and sheltered suction is cos; a pixel covers area/cos of surface, so each loses one cos.
 * `both` also returns the exact opposite directions, from the same pictures (`opposite`).
 */
export function measure(craft, dirs, px, { turn = 27, crop = true } = {}) {
  const nor = normals(craft.tri), [cx, cy, cz] = craft.com, out = new Float64Array(dirs.length * 12), opposite = new Float64Array(dirs.length * 12)
  let pixels = 0
  dirs.forEach((w, d) => {
    const p = draw(craft, w, px, turn, crop), { u, v, nx, ny } = p, o = d * 12; pixels += nx * ny
    const sum = (ids, z, sign, wind, lee) => {
      const s = new Float64Array(12)
      for (let y = 0, i = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) {
        const id = ids[i]; if (!id) continue
        const t = id * 3 - 3; let c = nor[t] * w[0] + nor[t + 1] * w[1] + nor[t + 2] * w[2]
        const g = c * sign < 0 ? -1 : 1, X = nor[t] * g, Y = nor[t + 1] * g, Z = nor[t + 2] * g; c = Math.abs(c)
        const a = (p.i0 + x + 0.5) * px, b = (p.j0 + y + 0.5) * px, q = z[i]
        const rx = u[0] * a + v[0] * b + w[0] * q - cx, ry = u[1] * a + v[1] * b + w[1] * q - cy, rz = u[2] * a + v[2] * b + w[2] * q - cz
        const tx = ry * Z - rz * Y, ty = rz * X - rx * Z, tz = rx * Y - ry * X
        s[0] += X * c; s[1] += Y * c; s[2] += Z * c; s[3] += tx * c; s[4] += ty * c; s[5] += tz * c
        s[6] += X; s[7] += Y; s[8] += Z; s[9] += tx; s[10] += ty; s[11] += tz
      }
      for (let k = 0; k < 6; k++) { wind[0][wind[1] + k] = -2 * px * px * s[k]; lee[0][lee[1] + 6 + k] = px * px * s[k + 6] }
    }
    // The nearest surface is windward here and the sheltered one for the opposite wind; the farthest is the reverse.
    sum(p.near, p.zn, 1, [out, o], [opposite, o]); sum(p.far, p.zf, -1, [opposite, o], [out, o])
  })
  return { out, opposite, pixels }
}

/** Exact answer for a craft with no hollows: every facet facing the wind, no pixels. */
export function exactConvex(craft, w) {
  const nor = normals(craft.tri), s = new Float64Array(12), T = craft.tri
  for (let t = 0; t < T.length; t += 9) {
    const n = nor.subarray(t / 3, t / 3 + 3), c = n[0] * w[0] + n[1] * w[1] + n[2] * w[2]
    const e = [0, 1, 2].map((k) => T[t + 3 + k] - T[t + k]), f = [0, 1, 2].map((k) => T[t + 6 + k] - T[t + k])
    const A = Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) / 2
    const r = [0, 1, 2].map((k) => (T[t + k] + T[t + 3 + k] + T[t + 6 + k]) / 3 - craft.com[k]), m = c > 0 ? -2 * c * c * A : -c * A, o = c > 0 ? 0 : 6
    for (let k = 0; k < 3; k++) { s[o + k] += n[k] * m; s[o + 3 + k] += (r[(k + 1) % 3] * n[(k + 2) % 3] - r[(k + 2) % 3] * n[(k + 1) % 3]) * m }
  }
  return s
}
