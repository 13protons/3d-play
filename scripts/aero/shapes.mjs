// Where the pictures mislead: thin fins, double counting, hollow or hidden surfaces, drag against known values. Usage: node scripts/aero/shapes.mjs
import { craft, craftNamed, box, can, lathe } from './craft.mjs'
import { exactConvex, measure } from './cpu.mjs'
import { toward } from './views.js'
const size = (a, o = 0) => Math.hypot(a[o], a[o + 1], a[o + 2]), pc = (x, d = 1) => `${(x * 100).toFixed(d)}%`, made = {}
const at = (name, w, px = 0.005, options) => { const { out } = measure(typeof name === 'string' ? made[name] ??= craftNamed(name) : name, [w], px, { turn: 7, ...options }); return out }
const spread = (list) => { const s = [...list].sort((a, b) => a - b); return `median ${pc(s[s.length >> 1])}, worst ${pc(s.at(-1))}` }

console.log('THIN FIN edge-on: a lone 5 x 4 m fin, front edge only. Error of push over 40 picture angles')
for (const thick of [0.1, 0.03, 0.01]) {
  const fin = craft([box([0.9, -thick / 2, -4], [5.9, thick / 2, 0])]), w = [0, 0, 1], e = exactConvex(fin, w)
  for (const px of [0.05, 0.02]) console.log(`  ${thick * 100} cm thick, ${px * 100} cm pixels:`, spread(Array.from({ length: 40 }, (_, i) => Math.abs(measure(fin, [w], px, { turn: 2 + i * 2.13 }).out[2] / e[2] - 1))), '| lined up with the pixels:', pc(Math.abs(measure(fin, [w], px, { turn: 0 }).out[2] / e[2] - 1)))
}

console.log('\nLIFT of the winged craft (sideways push / 40 m2 of wing, sheltered counted at 0.3) against a thin-wing estimate: 2 pi a / (1 + 2 / 2.95)')
for (const a of [2, 5, 10, 15, 20]) {
  // Tilt toward +y so the wings, which lie in the x-z plane, meet the air at angle a. Lift is across the wind.
  const w = toward(a, 90), lift = (n) => { const o = at(n, w), F = [0, 1, 2].map((k) => o[k] + 0.3 * o[k + 6]); return -(F[1] * w[2] - F[2] * w[1]) }, wing = lift('winged') - lift('wingless')
  console.log(`  ${a} deg: pictures give`, (wing / 40).toFixed(3), ' thin wing', (2 * Math.PI * a * Math.PI / 180 / (1 + 2 / 2.95)).toFixed(3))
}

console.log('\nDOUBLE COUNTING: push of body and wings drawn apart and added, against drawn together')
const finsOnly = craft([box([0.9, -0.05, -4], [5.9, 0.05, 0]), box([-5.9, -0.05, -4], [-0.9, 0.05, 0]), box([-0.05, 0.9, -6], [0.05, 3.4, -4]), box([0.9, -0.05, -6], [2.9, 0.05, -4.6]), box([-2.9, -0.05, -6], [-0.9, 0.05, -4.6])])
for (const [t, p] of [[0, 0], [5, 90], [20, 90], [90, 90], [90, 0], [60, 45]]) { const w = toward(t, p), both = at('winged', w), a = at('wingless', w), f = at(finsOnly, w); console.log(`  wind ${t} deg from nose, ${p} around: windward`, pc((size(a.map((x, i) => x + f[i])) / size(both) - 1)), 'sheltered', pc(size(a.map((x, i) => x + f[i]), 6) / size(both, 6) - 1), '| fins are', pc(1 - size(a) / size(both)), 'of the windward push') }

console.log('\nHOLLOW OR OPEN SHAPES')
const tube = at('tube', [0, 0, 1]), closed = at('cylinder', [0, 0, 1]); console.log('  open pipe end-on: windward', tube[2].toFixed(2), 'against', closed[2].toFixed(2), 'with its ends closed')
for (const t of [3, 10]) console.log(`  open pipe ${t} deg off: along-body push`, at('tube', toward(t, 0))[2].toFixed(2), 'closed', at('cylinder', toward(t, 0))[2].toFixed(2))
const nozzle = at('upper', [0, 0, 1]), plain = craft([can(1.6, 8, 32, 0, 0, 10), lathe([[1.6, 14], [0, 18]], 32)]), disc = Math.PI * 1.6 ** 2
console.log('  upper stage, wind on the nose: pull on its base', (-nozzle[8]).toFixed(2), 'm2 with the engine bell,', (-at(plain, [0, 0, 1])[8]).toFixed(2), 'with a flat base, whose area is', disc.toFixed(2))

console.log('\nHIDDEN FACES: push on all faces turned to the wind, sheltered or not, against what the pictures keep')
for (const [name, dirs] of [['tandem', [[90, 0], [90, 20], [90, 90]]], ['rocket', [[0, 0], [10, 0], [90, 0]]], ['hundredSimple', [[0, 0], [10, 20], [90, 0], [90, 45]]]]) for (const d of dirs) { const w = toward(...d), e = exactConvex(made[name] ??= craftNamed(name), w), m = at(name, w, 0.02); console.log(`  ${name}, wind ${d[0]} deg from nose, ${d[1]} around: windward kept`, pc(size(m) / size(e)), 'sheltered kept', pc(size(m, 6) / size(e, 6))) }

console.log('\nDRAG COEFFICIENT, windward pictures only (f1 = 1), on the area of the widest circle')
const cd = (n, area, w = [0, 0, 1]) => { const o = at(n, w); return [-(o[0] * w[0] + o[1] * w[1] + o[2] * w[2]) / area, -(o[6] * w[0] + o[7] * w[1] + o[8] * w[2]) / area].map((x) => x.toFixed(2)).join(', sheltered ') }
const smooth = craft([can(2, 12, 64, 0, 0, 0), can(1.6, 8, 64, 0, 0, 10), lathe([[1.6, 14], [0, 18]], 64)]), faired = craft([can(2, 12, 64, 0, 0, 0), lathe([[2, 6], [0, 11]], 64)])
for (const [label, n, area, w] of [['sphere', 'sphere', 4 * Math.PI], ['cylinder end-on', 'cylinder', Math.PI * 2.25], ['cylinder side-on', 'cylinder', 30, [1, 0, 0]], ['21.8 deg cone', craft([lathe([[0, 0], [1.6, 0], [0, 4]], 256)]), disc], ['two-stage rocket nose-on', 'rocket', 4 * Math.PI], ['same sizes, plain cylinders and cone', smooth, 4 * Math.PI], ['same, cone straight on to the booster', faired, 4 * Math.PI], ['long rocket nose-on', 'long', Math.PI * 4.5 ** 2]]) console.log('  ' + label.padEnd(40), cd(n, area, w))

console.log('\nDETAIL: push of other versions of a part shape, against the full one, over 60 directions')
const dirs = Array.from({ length: 60 }, (_, i) => toward(Math.acos(1 - 2 * (i + 0.5) / 60) * 180 / Math.PI, (i * 137.508) % 360)), many = (c) => measure(c, dirs, 0.05, { turn: 7 }).out
const compare = (label, a, b) => { const A = many(a), B = many(b); for (const [set, o] of [['windward', 0], ['sheltered', 6]]) console.log('  ' + label, set, spread(dirs.map((_, i) => Math.hypot(...[0, 1, 2].map((k) => B[i * 12 + o + k] - A[i * 12 + o + k])) / size(A, i * 12 + o)))) }
compare('made-up 100 parts, 288,000 to 19,200 triangles:', craftNamed('hundred'), craftNamed('hundredSimple'))
compare('real rocket redrawn as plain cylinders and a cone:', craftNamed('rocket'), smooth)
