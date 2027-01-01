// What the physics worker asks for and how delay changes a tumble. Usage: node scripts/aero/flight.mjs [port, default 9550]
import { registerHooks } from 'node:module'
import { open } from './browser.mjs'
import { GRIDS, gridViews, lookup } from './views.js'
registerHooks({ resolve: (s, c, next) => next(s.startsWith('.') && !/\.\w+$/.test(s) ? `${s}.ts` : s, c) })
const sim = '../../src/sim/', { advanceTo } = await import(sim + 'integrator/adaptive.ts'), { vehicleDerivatives } = await import(sim + 'vehicle/dynamics.ts')

console.log('FORCE QUESTIONS PER CALL of the worker\'s own integrator (tolerance 1e-10), each needing the previous answer')
const R = 6371000, GM = 3.986e14, still = { t0: 0, t1: 1e6, p0: [0, 0, 0], p1: [0, 0, 0], v0: [0, 0, 0], v1: [0, 0, 0], id: 'earth' }
const surface = { radius: R, angularVelocity: 7.29e-5, rotationAxis: [0, 0, 1], atmosphere: { loadRadiusMultiplier: 1.25, model: 'exponential', surfaceDensity: 1.225, scaleHeight: 7200, maxAltitude: 120000 } }
for (const [label, altitude, speed, down] of [['climb, 10 km, 400 m/s', 10e3, 400, -60], ['fall, 5 km, 250 m/s', 5e3, 250, 90], ['entry, 60 km, 7.5 km/s', 60e3, 7500, 3], ['entry, 35 km, 6 km/s', 35e3, 6000, 5]])
  for (const [dt, rate] of [[1 / 60, '1x'], [1 / 6, '10x'], [10, '1000x, one 10 s slice']]) {
    let asked = 0; const a = down * Math.PI / 180, y = new Float64Array([R + altitude, 0, 0, -speed * Math.sin(a), speed * Math.cos(a), 0]), start = [...y]
    const wind = (v) => { const u = [v[3] + surface.angularVelocity * v[1], v[4] - surface.angularVelocity * v[0]]; return Math.atan2(u[1], u[0]) }
    const gravity = (t, s, d) => { const r = Math.hypot(s[0], s[1], s[2]), g = -GM / r ** 3; d.set([s[3], s[4], s[5], g * s[0], g * s[1], g * s[2]]) }
    advanceTo(y, 0, dt, vehicleDerivatives({ gravity, parentId: 'earth', bodyCurves: [still], bodySurfaces: new Map([['earth', surface]]), resources: { dryMass: 3000, fuelMass: 0, mass: 3000 }, aero: { model: 'simple-drag', dragCoefficient: 1, referenceArea: 20 }, orientation: [0, 0, 0, 1], angularVelocity: [0, 0, 0], throttle: 0, simTime: 0, onAeroForce: () => asked++ }), 1e-10)
    console.log(label.padEnd(24), rate.padEnd(22), 'asked', `${asked}`.padStart(4), '| wind turned', Math.abs((wind(y) - wind(start)) * 180 / Math.PI).toFixed(3), 'deg | speed', speed, 'to', Math.hypot(y[3], y[4], y[5]).toFixed(0), 'm/s, altitude', ((Math.hypot(y[0], y[1]) - R) / 1000).toFixed(1), 'km')
  }

const grid = GRIDS.v650, views = gridViews(grid), b = await open(Number(process.argv[2] ?? 9550)), e = 1e-4, minus = (w) => w.map((x) => -x)
const key = (w) => w.map((x) => Math.round(x * 1e4) + 0).join(), at = new Map(views.map((w, i) => [key(w), i]))
// Each table also gets its lean toward spin about y, which is all a flat tumble needs.
const crafts = {}
for (const name of ['upper', 'rocket']) {
  const s = await b.run({ test: 'views', name, px: 0.05, dirs: views, spins: [[0, 0, 0], [0, e, 0], [0, -e, 0]], worker: true })
  const order = (k) => Float64Array.from(views.flatMap((w, i) => [...s[k].slice(i * 12, i * 12 + 6), ...s[k].slice(at.get(key(minus(w))) * 12 + 6, at.get(key(minus(w))) * 12 + 12)])), up = order(1), down = order(2)
  crafts[name] = { calm: order(0), lean: up.map((x, i) => (x - down[i]) / (2 * e)) }
}
b.close()

const out = new Float64Array(12), w = [0, 0, 0]
const t0 = performance.now(); let keep = 0
for (let i = 0; i < 2e6; i++) { const a = i * 0.0017, p = i * 0.00073; w[0] = Math.sin(a) * Math.cos(p); w[1] = Math.sin(a) * Math.sin(p); w[2] = Math.cos(a); keep += lookup(crafts.rocket.calm, grid, w, out)[2] }
if (!Number.isFinite(keep)) throw new Error('lookup gave no number')
console.log(`\nLOOKUP on the CPU: ${((performance.now() - t0) / 2e6 * 1e3).toFixed(2)} microseconds each (2 million, 12 numbers, four views)`)

console.log('\nTUMBLE: let go sideways on to the wind, one flat swing. Sheltered pull counted at 0.3. Peak angle of swing in each 2 s window; it should shrink')
// Moving the twist to the true centre of mass: twist - (centre - table point) x push. Masses and inertias from two-stage-ascent.json.
for (const [label, name, arm, inertia, q, V] of [
  ['empty upper stage, 40 kPa', 'upper', 1.8, 92000, 40000, 300],
  ['whole rocket, fuelled, 40 kPa', 'rocket', 0, 268000 + 101000 * 2.6 ** 2 * 0.94 + 32000 * 7.4 ** 2 + 1000 * 13.4 ** 2, 40000, 400]]) {
  const { calm, lean } = crafts[name], f = new Float64Array(12)
  const turn = (theta, rate, damped = true) => { const d = [Math.sin(theta), 0, Math.cos(theta)], one = (t) => { lookup(t, grid, d, f); return f[4] + 0.3 * f[10] - arm * (f[0] + 0.3 * f[6]) }; return q * (one(calm) + (damped ? one(lean) * -rate / V : 0)) / -inertia }
  const fly = (step, frame, mode) => {
    let th = Math.PI / 2, v = 0, asked = [th, v], ready = [th, v], stats = [], peak = 0, fastest = 0
    const answer = ([a, r]) => { const h = 0.02, g = 1e-2, base = turn(a, r); return { a, r, base, da: (turn(a + h, r) - turn(a - h, r)) / (2 * h), dr: (turn(a, r + g) - turn(a, r - g)) / (2 * g) } }
    let held = answer(asked), next = held
    const n = Math.round(frame / step), frames = Math.round(8 / frame)
    for (let i = 0; i < frames; i++) {
      if (mode !== 'table') { held = next; next = answer([th, v]) }
      for (let k = 0; k < n; k++) { const acc = mode === 'table' ? turn(th, v) : held.base + (mode === 'slopes' ? held.da * (th - held.a) + held.dr * (v - held.r) : 0); v += acc * step; th += v * step; peak = Math.max(peak, Math.abs(th)); fastest = Math.max(fastest, Math.abs(v)) }
      if ((i + 1) % Math.round(2 / frame) === 0) { stats.push((peak * 180 / Math.PI).toFixed(0)); peak = 0 }
    }
    return `${stats.map((x) => x.padStart(6)).join('')} deg, fastest ${fastest.toFixed(1)} rad/s`
  }
  console.log(label); const s = 1 / 60
  for (const [what, args] of [['near-exact: table every 0.25 ms', [s / 64, s, 'table']], ['table every 1/60 s', [s, s, 'table']], ['table every 1/240 s', [s / 4, s, 'table']], ['GPU, one frame late, held', [s, s, 'held']], ['GPU, one frame late, slopes', [s, s, 'slopes']], ['GPU, one 30 fps frame late, held', [s, 2 * s, 'held']], ['GPU, one 30 fps frame late, slopes', [s, 2 * s, 'slopes']], ['if 10x warp let it turn: table every 1/60 s', [s, 10 * s, 'table']], ['if 10x warp let it turn: one frame late, slopes', [s, 10 * s, 'slopes']]]) console.log('  ', what.padEnd(48), fly(...args))
}
