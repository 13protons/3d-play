// Time to fill the 602-view table on one CPU core, each opposite pair drawn once. Usage: node scripts/aero/bench-cpu.mjs [crafts, comma separated]
import { craftNamed } from './craft.mjs'
import { measure } from './cpu.mjs'
import { GRIDS, gridViews } from './views.js'
const views = gridViews(GRIDS.v602), half = views.filter((w) => w[2] > 1e-9 || (Math.abs(w[2]) < 1e-9 && (w[1] > 1e-9 || (Math.abs(w[1]) < 1e-9 && w[0] > 0))))
if (half.length !== 301) throw new Error(`expected 301 pairs, got ${half.length}`)
for (const name of (process.argv[2] ?? 'rocket,upper,winged,long,hundredSimple,hundred').split(',')) {
  const c = craftNamed(name), few = half.filter((_, i) => i % 8 === 0)
  measure(c, few, 0.1)
  for (const [cm, options] of [[5, { turn: 7 }], [5, { turn: 27 }], [5, { turn: 7, crop: false }], [10, { turn: 7 }], [20, { turn: 7 }]]) {
    // Every eighth pair, three rounds, scaled up: whole tables for the largest craft take tens of seconds.
    const times = [0, 1, 2].map(() => { const t = performance.now(); measure(c, few, cm / 100, options); return (performance.now() - t) * 301 / few.length }).sort((a, b) => a - b)
    console.log(name.padEnd(14), `${cm} cm turn ${options.turn} ${options.crop === false ? 'uncropped' : 'cropped'}`.padEnd(26), 'table s', times.map((t) => (t / 1000).toFixed(2)).join(' '))
  }
}
