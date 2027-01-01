// Errors of lean pictures and blended tables against 0.5 cm pictures. Usage: node scripts/aero/accuracy.mjs <craft> [fine cm, default 0.5] [cm for tables without pixel error, default 1]
import { craftNamed } from './craft.mjs'
import { GRIDS, gridViews, lookup, toward } from './views.js'
import { measureMany, stop } from './pool.mjs'

const name = process.argv[2] ?? 'rocket', fine = (process.argv[3] ?? 0.5) / 100, smooth = (process.argv[4] ?? 1) / 100
const began = performance.now()
// Fixed probe directions, never on a table row: 200 within 15 degrees of the nose (evenly in angle, so dense near it), and 200 plus their opposites anywhere.
const nose = Array.from({ length: 200 }, (_, i) => toward(15 * (i + 0.5) / 200, (i * 137.508 + 3.3) % 360))
const half = Array.from({ length: 200 }, (_, i) => toward(Math.acos(1 - (i + 0.5) / 200) * 180 / Math.PI, (i * 137.508 + 3.3) % 360))
const probes = [...nose, ...half, ...half.map((w) => w.map((x) => -x))]
/** Force at every probe, drawing each opposite pair once. */
const atProbes = async (px, options) => {
  const { out, opposite } = await measureMany(name, [...nose, ...half], px, options)
  return Float64Array.from([...out, ...opposite.subarray(200 * 12)])
}
/** A table, drawing each opposite pair once: direction v's partner is found by position. */
const tableOf = async (g, px, options) => {
  const views = gridViews(GRIDS[g]), key = (w) => w.map((x) => (Math.round(x * 1e5) + 0) || 0).join(), at = new Map(views.map((w, i) => [key(w), i]))
  const firsts = views.map((w, i) => i).filter((i) => i <= at.get(key(views[i].map((x) => -x))))
  const { out, opposite } = await measureMany(name, firsts.map((i) => views[i]), px, options), table = new Float64Array(views.length * 12)
  firsts.forEach((i, k) => { table.set(out.subarray(k * 12, k * 12 + 12), i * 12); table.set(opposite.subarray(k * 12, k * 12 + 12), at.get(key(views[i].map((x) => -x))) * 12) })
  return table
}
const blended = (table, g, turned) => { const o = new Float64Array(probes.length * 12), one = new Float64Array(12); probes.forEach((w, i) => o.set(lookup(table, GRIDS[g], w, one, turned), i * 12)); return o }
const size = (a, o) => Math.hypot(a[o], a[o + 1], a[o + 2])
/** Median / 95th percentile / worst: push error in %, twist error in cm of lever arm (twist error / push), for windward and sheltered. */
const errors = (got, truth, from, to) => [0, 6].map((set) => {
  const list = Array.from({ length: to - from }, (_, k) => {
    const o = (from + k) * 12 + set, d = Array.from({ length: 6 }, (_, c) => got[o + c] - truth[o + c]), F = size(truth, o)
    return [size(d, 0) / F * 100, size(d, 3) / F * 100]
  })
  return [0, 1].map((c) => { const e = list.map((x) => x[c]).sort((a, b) => a - b), n = e.length; return [e[n >> 1], e[Math.floor(n * 0.95)], e[n - 1]].map((x) => x.toFixed(2)).join('/') })
})
const truth = await atProbes(fine)
const show = (label, got, ref = truth, groups = [['nose', 0, 200], ['all', 200, 600]]) => groups.forEach(([where, from, to], i) => {
  const [w, l] = errors(got, ref, from, to)
  console.log((i ? '' : label).padEnd(44), where.padEnd(5), '| windward push %', w[0].padEnd(16), 'arm cm', w[1].padEnd(18), '| sheltered push %', l[0].padEnd(16), 'arm cm', l[1])
})
const c = craftNamed(name)
console.log(`${name}: ${c.tri.length / 9} triangles. Each cell is median/95th percentile/worst.`)
console.log('REFERENCE ITSELF'); show(`${smooth * 100} cm against fine`, await atProbes(smooth)); show('fine, picture turned 40 instead of 27', await atProbes(fine, { turn: 40 }))
console.log('PIXELS ONLY, pictures at the probe directions')
for (const cm of [5, 10, 20]) show(`${cm} cm`, await atProbes(cm / 100))
for (const turn of [0, 7, 40]) show(`5 cm, turned ${turn}`, await atProbes(0.05, { turn }))
const same = await atProbes(0.05), loose = await atProbes(0.05, { crop: false })
console.log('cropping changes a result by at most', Math.max(...same.map((x, i) => Math.abs(x - loose[i]))))
const table = await tableOf('v602', fine), lean = {}
console.log('PIXELS ONLY, at the 602 table directions')
for (const cm of [5, 10, 20]) show(`${cm} cm`, lean[cm] = await tableOf('v602', cm / 100), table, [['nose', 0, 121], ['all', 0, 602]])
console.log('BLENDING ONLY, tables without pixel error ')
for (const g of Object.keys(GRIDS)) { const t = g === 'v602' ? table : await tableOf(g, smooth); show(`${g}`, blended(t, g)); show(`${g}, turned with the wind`, blended(t, g, true)) }
console.log('TOTAL')
for (const cm of [5, 10, 20]) { show(`v602 ${cm} cm`, blended(lean[cm], 'v602')); show(`v602 ${cm} cm, turned with the wind`, blended(lean[cm], 'v602', true)) }
for (const g of ['v326', 'v650']) for (const cm of [5, 10]) show(`${g} ${cm} cm, turned with the wind`, blended(await tableOf(g, cm / 100), g, true))
console.log(`${((performance.now() - began) / 1000).toFixed(0)} s`)
stop()
