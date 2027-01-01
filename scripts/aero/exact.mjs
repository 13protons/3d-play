// Proves the fine reference (0.5 cm) against textbook formulas. Usage: node scripts/aero/exact.mjs [pixel cm, default 0.5]
import { craftNamed } from './craft.mjs'
import { measure, exactConvex } from './cpu.mjs'
import { toward } from './views.js'
const px = (process.argv[2] ?? 0.5) / 100, R = 2, r = 1.5, L = 10
const sin = (d) => Math.sin(d * Math.PI / 180), cos = (d) => Math.cos(d * Math.PI / 180)
// The plate is 4 x 3 m and 1 mm thick; its edges count when it is nearly edge-on.
const plate = (t, n) => { const w = toward(t, 23); return 12 * w[2] ** n + 0.003 * w[0] ** n + 0.004 * w[1] ** n }
// Push along the wind: windward from 2cos^2, sheltered from cos.
const cases = [
  ['sphere', 37, 2 * Math.PI * R * R / 2, Math.PI * R * R * 2 / 3],
  ...[0, 10, 30, 60, 80].map((t) => ['plate', t, 2 * plate(t, 3), plate(t, 2)]),
  ['cylinder', 90, 4 / 3 * 2 * r * L, Math.PI / 2 * r * L],
  ['cylinder', 0, 2 * Math.PI * r * r, Math.PI * r * r],
  ['cylinder', 50, 2 * Math.PI * r * r * cos(50) ** 3 + 4 / 3 * 2 * r * L * sin(50) ** 3, Math.PI * r * r * cos(50) ** 2 + Math.PI / 2 * r * L * sin(50) ** 2],
]
const made = {}; let worst = 0
console.log(`pixel ${px * 100} cm: error of push along the wind against the formula; error of all 12 numbers against the flat-faceted shape's own exact sum`)
for (const [name, theta, wind, lee] of cases) {
  const c = made[name] ??= craftNamed(name), w = toward(theta, 23), { out } = measure(c, [w], px), e = exactConvex(c, w)
  const along = (o) => -(out[o] * w[0] + out[o + 1] * w[1] + out[o + 2] * w[2])
  const dif = (o, n = 0) => Math.hypot(out[o] - e[o], out[o + 1] - e[o + 1], out[o + 2] - e[o + 2]) / Math.hypot(e[o - n], e[o - n + 1], e[o - n + 2])
  const errors = [along(0) / wind - 1, along(6) / lee - 1]; worst = Math.max(worst, ...errors.map(Math.abs))
  console.log(name.padEnd(9), `${theta}`.padStart(3), 'deg  formula: windward', (errors[0] * 100).toFixed(3) + '%', 'sheltered', (errors[1] * 100).toFixed(3) + '%',
    '| facets: push', (dif(0) * 100).toFixed(3) + '%', (dif(6) * 100).toFixed(3) + '%', 'twist/push cm', (dif(3, 3) * 100).toFixed(2), (dif(9, 3) * 100).toFixed(2))
}
if (px <= 0.005 && worst > 0.005) throw new Error('reference is off by more than 0.5%')
