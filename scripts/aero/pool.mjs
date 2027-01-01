// Runs measure() over many directions on 6 worker threads: await measureMany('rocket', directions, pixelMetres, options). Used by accuracy.mjs.
import { Worker, isMainThread, parentPort } from 'node:worker_threads'
import { craftNamed } from './craft.mjs'
import { measure } from './cpu.mjs'

if (!isMainThread) {
  const made = {}
  parentPort.on('message', ({ job, name, dirs, px, options }) => {
    const { out, opposite } = measure(made[name] ??= craftNamed(name), dirs, px, options)
    parentPort.postMessage({ job, out, opposite })
  })
}
const workers = [], waiting = new Map(); let jobs = 0
/** { out, opposite }: 12 numbers per direction, and the same for each exact opposite. */
export async function measureMany(name, dirs, px, options) {
  while (workers.length < 6) { const w = new Worker(new URL(import.meta.url)); w.on('message', (m) => waiting.get(m.job)(m)); w.on('error', (e) => { throw e }); workers.push(w) }
  const size = Math.ceil(dirs.length / 24), out = new Float64Array(dirs.length * 12), opposite = new Float64Array(dirs.length * 12)
  await Promise.all(Array.from({ length: Math.ceil(dirs.length / size) }, (_, i) => new Promise((done) => {
    const job = ++jobs
    waiting.set(job, (m) => { out.set(m.out, i * size * 12); opposite.set(m.opposite, i * size * 12); waiting.delete(job); done() })
    workers[i % 6].postMessage({ job, name, dirs: dirs.slice(i * size, (i + 1) * size), px, options })
  })))
  return { out, opposite }
}
export const stop = () => workers.forEach((w) => w.terminate())
