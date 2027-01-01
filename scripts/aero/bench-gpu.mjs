// GPU tables in headless Chrome. Usage: node scripts/aero/bench-gpu.mjs <agree|time|hitch|live> [port, default 9500] [crafts, comma separated]
import { open } from './browser.mjs'
import { craftNamed } from './craft.mjs'
import { measure } from './cpu.mjs'
import { GRIDS, gridViews } from './views.js'

const [what = 'agree', port = 9500, crafts] = process.argv.slice(2), names = (crafts ?? 'rocket,upper,winged,long,hundred').split(',')
const b = await open(Number(port)), f = (x, d = 1) => x.toFixed(d), three = (s, d = 1) => `${f(s.median, d)}/${f(s.p95, d)}/${f(s.worst, d)}`
const tests = {
  async agree() {
    for (const name of names) {
      const c = craftNamed(name), views = gridViews(GRIDS.v602).filter((_, i) => i % 5 === 0), cpu = measure(c, views, 0.05, { turn: 7 }), all = await b.run({ test: 'table', name, px: 0.05, worker: true })
      const list = views.flatMap((_, i) => [[0, cpu.out], [6, cpu.opposite]].map(([set, t]) => { const o = i * 12 + set, g = i * 5 * 12 + set, F = Math.hypot(t[o], t[o + 1], t[o + 2]), gap = (k) => Math.hypot(...[0, 1, 2].map((c) => all[g + k + c] - t[o + k + c])) / F * 100; return [gap(0), gap(3)] }))
      const q = (k) => { const s = list.map((x) => x[k]).sort((x, y) => x - y); return [0.5, 0.95, 1].map((p) => s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(3)).join('/') }
      console.log(name.padEnd(8), 'GPU against CPU, same pictures: push %', q(0), ' arm cm', q(1))
      if (list.some((x) => x[0] > 3)) throw new Error('GPU and CPU disagree')
    }
  },
  async time() {
    for (const name of names) for (const [px, turn, sheet, grid] of [[0.05, 7, 2048, 'v602'], [0.05, 27, 2048, 'v602'], [0.05, 7, 4096, 'v602'], [0.05, 7, 2048, 'v974'], [0.1, 7, 2048, 'v602'], [0.2, 7, 2048, 'v602']]) {
      const r = await b.run({ test: 'time', name, px, turn, sheet, grid, worker: true })
      console.log(name.padEnd(8), `${px * 100} cm`.padEnd(6), `turn ${turn}`.padEnd(8), grid, `sheet ${sheet}`, '| whole table ms', three(r.total).padEnd(18), '| one submission ms', three(r.submission).padEnd(16), `x${r.sheets}`.padEnd(5), '| MB in use', f(r.MB).padEnd(6), 'if all kept', f(r.Mpixels * 8, 0), r.errors ?? '')
    }
  },
  // A 1080p page drawing its own load while a worker fills tables on a device of its own.
  async hitch() {
    for (const name of names) for (const rest of [-1, 16]) for (const sheet of [2048]) {
      const r = await b.run({ test: 'trickle', name, px: 0.05, rest, sheet, frames: 400, times: rest < 0 ? 20 : 3 }), s = (x) => `${three(x)} late ${x.late}/${x.n}`
      console.log(name.padEnd(8), `sheet ${sheet}`, (rest < 0 ? 'no rest' : `rest ${rest} ms`).padEnd(11), '| one table ms', f(r.result.ms / (rest < 0 ? 20 : 3), 0).padEnd(6), '| ms between frames before', s(r.before).padEnd(30), 'during', s(r.during), '| page GPU ms before', three(r.before.gpu).padEnd(15), 'during', three(r.during.gpu))
    }
  },
  async live() {
    for (const frames of [0, 400]) for (const name of names) for (const [kind, px, views] of [['ping', 0.05], ['drawn', 0.05, 2], ['drawn', 0.05, 6], ['drawn', 0.1, 2], ['stored', 0.05], ['stored', 0.1], ['stored', 0.2]]) {
      if (kind === 'ping' && name !== names[0]) continue
      const r = await b.run({ test: 'live', name, px, kind, views, worker: true, frames, gap: frames && 5, rounds: frames ? 150 : 200 }).catch((e) => ({ failed: String(e).slice(0, 200) })), x = r.result ?? r
      if (x.failed) { console.log(name, kind, x.failed); continue }
      console.log((frames ? 'busy page ' : 'idle page ').padEnd(10), name.padEnd(8), kind.padEnd(7), `${px * 100} cm`.padEnd(6), `${views ?? ''}`.padEnd(2), '| delay to worker ms', three(x.delay, 2).padEnd(18), '| GPU ms', (x.gpu ? three(x.gpu, 2) : '-').padEnd(16), '| MB', f(x.MB), x.errors ?? '')
    }
  },
}
try { await tests[what]() } finally { b.close() }
