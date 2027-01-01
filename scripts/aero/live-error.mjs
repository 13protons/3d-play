// What per-pixel live forces gain and what stale answers cost. Usage: node scripts/aero/live-error.mjs [craft] [port, default 9540]
import { open } from './browser.mjs'
import { GRIDS, gridViews, lookup, nearest, toward } from './views.js'
const name = process.argv[2] ?? 'rocket', b = await open(Number(process.argv[3] ?? 9540)), grid = GRIDS.v650
const minus = (w) => w.map((x) => -x), cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = (a) => a.map((x) => x / Math.hypot(...a))
const probes = (n, max) => Array.from({ length: n }, (_, i) => toward(max ? max * (i + 0.5) / n : Math.acos(1 - 2 * (i + 0.5) / n) * 180 / Math.PI, (i * 137.508 + 3.3) % 360))
const sets = { nose: probes(150, 15), all: probes(300) }
const draw = (dirs, px, spins) => b.run({ test: 'views', name, px, dirs, spins, worker: true })
/** Windward and sheltered sets for each direction, drawn exactly. */
const exact = async (dirs, px) => { const [r] = await draw([...dirs, ...dirs.map(minus)], px); return dirs.map((_, i) => [...r.slice(i * 12, i * 12 + 6), ...r.slice((i + dirs.length) * 12 + 6, (i + dirs.length) * 12 + 12)]) }
const quarters = (list, d = 2) => { const s = [...list].sort((x, y) => x - y), n = s.length; return [s[n >> 1], s[Math.floor(n * 0.95)], s[n - 1]].map((x) => x.toFixed(d)).join('/') }
const show = (label, got, truth, kinds = [0, 6]) => console.log(label.padEnd(50), kinds.map((o) => {
  const gap = (k) => got.map((g, i) => Math.hypot(...[0, 1, 2].map((c) => g[o + k + c] - truth[i][o + k + c])) / Math.hypot(truth[i][o], truth[i][o + 1], truth[i][o + 2]) * 100)
  return `| ${o ? 'sheltered' : 'windward'} push % ${quarters(gap(0)).padEnd(18)} arm cm ${quarters(gap(3)).padEnd(18)}`
}).join(''))
try {
  console.log(`${name}, median/95th/worst\nSTORED PICTURES re-lit for the exact wind (c1), a FRESH DRAWING (c2) and the summed TABLE, against 1 cm drawings`)
  const views = gridViews(grid), truth = {}
  for (const where in sets) truth[where] = await exact(sets[where], 0.01)
  for (const px of [0.05, 0.1, 0.2]) {
    const t = await b.run({ test: 'table', name, px, grid: 'v650', worker: true }), opposite = new Map(views.map((w, i) => [w.map((x) => Math.round(x * 1e4) + 0).join(), i]))
    const table = new Float64Array(t.length); views.forEach((w, i) => { const o = opposite.get(minus(w).map((x) => Math.round(x * 1e4) + 0).join()); for (let c = 0; c < 6; c++) { table[i * 12 + c] = t[i * 12 + c]; table[i * 12 + 6 + c] = t[o * 12 + 6 + c] } })
    for (const where in sets) {
      const dirs = sets[where], jobs = [], weights = []
      for (const w of [...dirs, ...dirs.map(minus)]) for (const [view, weight] of nearest(grid, w)) { jobs.push({ w, view }); weights.push(weight) }
      const r = await b.run({ test: 'reuse', name, px, grid: 'v650', jobs, worker: true }), mix = (i, c) => [0, 1, 2, 3].reduce((s, k) => s + weights[i * 4 + k] * r[(i * 4 + k) * 12 + c], 0)
      show(`${where} ${px * 100} cm stored pictures`, dirs.map((_, i) => Array.from({ length: 12 }, (_, c) => mix(c < 6 ? i : i + dirs.length, c))), truth[where])
      show(`${where} ${px * 100} cm fresh drawing`, await exact(dirs, px), truth[where])
      show(`${where} ${px * 100} cm table`, dirs.map((w) => [...lookup(table, grid, w, new Float64Array(12))]), truth[where])
    }
  }

  console.log('\nSPIN: per-pixel local wind is the truth; windward set, 2 cm, same pictures. "columns" = 18 extra numbers per view, straight line in spin')
  const dirs = sets.all.filter((_, i) => i % 2), step = 1e-4, basis = [[0, 0, 0], ...[0, 1, 2].flatMap((k) => [1, -1].map((s) => [0, 1, 2].map((c) => (c === k ? s * step : 0))))]
  const [calm, ...sides] = await draw(dirs, 0.02, basis)
  for (const [rate, speed] of [[0.2, 300], [1, 300], [5, 340], [5, 150]]) {
    const axis = unit([0.8, 0.55, 0.2]), spin = axis.map((x) => x * rate / speed), [real] = await draw(dirs, 0.02, [spin]), rows = (f) => dirs.map((_, i) => Array.from({ length: 6 }, (_, c) => f(i * 12 + c)))
    const want = rows((o) => real[o])
    show(`${rate} rad/s at ${speed} m/s, spin ignored`, rows((o) => calm[o]), want, [0])
    show(`${rate} rad/s at ${speed} m/s, 18 columns`, rows((o) => calm[o] + [0, 1, 2].reduce((s, k) => s + spin[k] * (sides[k * 2][o] - sides[k * 2 + 1][o]) / (2 * step), 0)), want, [0])
  }

  console.log('\nSTALE ANSWERS: wind has swung this far since the GPU was asked. Held, or carried on by slopes (from drawings 1 degree either side). Table for comparison is above.')
  const base = sets.all.filter((_, i) => i % 2), swing = base.map((w, i) => unit(cross(w, toward((i * 53) % 180, (i * 97) % 360)))), turned = (d) => base.map((w, i) => w.map((x, k) => x * Math.cos(d * Math.PI / 180) + swing[i][k] * Math.sin(d * Math.PI / 180)))
  const now = await exact(base, 0.02), ahead = await exact(turned(1), 0.02), behind = await exact(turned(-1), 0.02)
  for (const d of [1, 2, 5, 10, 20, 45]) {
    const want = await exact(turned(d), 0.02)
    show(`${d} deg, held`, now, want); show(`${d} deg, slopes`, now.map((n, i) => n.map((x, c) => x + d * (ahead[i][c] - behind[i][c]) / 2)), want)
  }
} finally { b.close() }
