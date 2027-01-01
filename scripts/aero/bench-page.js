// Browser side of bench-gpu.mjs: the same tests run in the page or in a worker that owns its own GPU device.
import { aero } from './gpu.js'
import { GRIDS, gridViews, toward } from './views.js'

const ready = {}
async function setup(name) {
  ready.device ??= (async () => {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }), big = ['maxBufferSize', 'maxStorageBufferBindingSize', 'maxTextureDimension2D']
    const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'].filter((f) => adapter.features.has(f)), requiredLimits: Object.fromEntries(big.map((k) => [k, adapter.limits[k]])) })
    device.onuncapturederror = (e) => { ready.errors = [...(ready.errors ?? []), e.error.message] }
    return device
  })()
  const device = await ready.device
  return ready[name] ??= (async () => {
    const craft = await fetch(`/craft/${name}`).then((r) => r.json())
    for (const k of ['tri', 'normals', 'hull']) craft[k] = new Float32Array(await fetch(`/craft/${name}/${k}`).then((r) => r.arrayBuffer()))
    const at = performance.now(), a = await aero(device, craft); await device.queue.onSubmittedWorkDone()
    return { a, device, setupMs: performance.now() - at }
  })()
}
const stats = (list) => { const s = [...list].sort((a, b) => a - b), q = (f) => s[Math.min(s.length - 1, Math.floor(s.length * f))]; return { median: q(0.5), p95: q(0.95), worst: s.at(-1), n: s.length } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const tests = {
  /** Draw and sum any directions, with spin over airspeed (radians per metre): windward for each, sheltered for its opposite. */
  async views({ name, px, dirs, spins = [[0, 0, 0]], most = 6 }) {
    const { a } = await setup(name), l = a.liveDrawer(px, most), out = []
    for (const spin of spins) { const all = []; for (let i = 0; i < dirs.length; i += most) all.push(...await l.run(dirs.slice(i, i + most), spin)); out.push(all) }
    l.destroy(); return out
  },
  /** Keep the table's pictures, then sum each for a nearby wind instead of its own: jobs are { w, view }. */
  async reuse({ name, px, grid, jobs }) {
    const { a } = await setup(name), f = await a.fill(gridViews(GRIDS[grid]), px, { sheet: 4096, keep: true }), { stage, at } = f.stored, out = []
    for (let i = 0; i < jobs.length; i += 600) out.push(...await stage.run([], jobs.slice(i, i + 600).map((j) => ({ w: j.w, view: at[j.view] }))))
    stage.destroy(); return out
  },
  async table({ name, px, grid = 'v602', turn, sheet }) { const { a } = await setup(name); return [...(await a.fill(gridViews(GRIDS[grid]), px, { turn, sheet })).out] },
  async time({ name, px, grid = 'v602', turn, sheet, rounds = 7 }) {
    const { a, setupMs } = await setup(name), views = gridViews(GRIDS[grid]), total = [], parts = []; let last
    for (let i = 0; i < rounds + 2; i++) {
      const at = performance.now(); let mark = at
      last = await a.fill(views, px, { turn, sheet, between: () => { if (i > 1) parts.push(performance.now() - mark); mark = performance.now() } })
      if (i > 1) total.push(performance.now() - at)
    }
    return { total: stats(total), submission: stats(parts), sheets: last.sheets, MB: last.bytes / 1e6, Mpixels: last.pixels / 1e6, setupMs, errors: ready.errors }
  },
  /** One answer at a time, as flight would ask: 'ping' is the bare readback, 'drawn' draws exact views, 'stored' sums pictures kept from the table. */
  async live({ name, px, kind, views = 2, rounds = 200, gap = 0 }) {
    const { a, device } = await setup(name), turn = 7, spin = [0.001, 0.002, 0]
    const stamps = device.features.has('timestamp-query') && device.createQuerySet({ type: 'timestamp', count: 2 })
    const resolve = device.createBuffer({ size: 256, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }), read = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const dirs = (i) => Array.from({ length: views }, (_, k) => toward((i * 7.3 + k * 2) % 180, (i * 41) % 360))
    let run, bytes = 0, close
    if (kind === 'drawn') { const l = a.liveDrawer(px, views, turn); run = (i, s) => l.run(dirs(i), spin, s); bytes = l.bytes; close = l.destroy }
    if (kind === 'stored') {
      const f = await a.fill(gridViews(GRIDS.v602), px, { turn, sheet: 4096, keep: true }), { stage, at } = f.stored
      // Four nearest pictures for the windward set, four around the opposite wind for the sheltered one.
      stage.setParams(px, spin); run = (i, s) => stage.run([], Array.from({ length: 8 }, (_, k) => ({ w: toward((i * 7.3) % 180, 0), view: at[(i * 31 + k * 75) % 602] })), s); bytes = f.pixels * 8; close = stage.destroy
    }
    if (kind === 'ping') { const b = device.createBuffer({ size: 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }), r = device.createBuffer({ size: 48, usage: 9 }); run = async () => { const e = device.createCommandEncoder(); e.copyBufferToBuffer(b, 0, r, 0, 48); device.queue.submit([e.finish()]); await r.mapAsync(1); r.unmap() }; close = () => b.destroy() }
    const wait = [], gpu = []
    for (let i = 0; i < rounds + 10; i++) { const at = performance.now(); await run(i); if (i >= 10) wait.push(performance.now() - at); if (gap) await sleep(gap) }
    if (stamps && kind !== 'ping') for (let i = 0; i < 40; i++) {
      await run(i, stamps); const e = device.createCommandEncoder(); e.resolveQuerySet(stamps, 0, 2, resolve, 0); e.copyBufferToBuffer(resolve, 0, read, 0, 16); device.queue.submit([e.finish()])
      await read.mapAsync(1); const t = new BigUint64Array(read.getMappedRange().slice()); read.unmap(); gpu.push(Number(t[1] - t[0]) / 1e6)
    }
    close()
    return { delay: stats(wait), gpu: gpu.length && stats(gpu), MB: bytes / 1e6, errors: ready.errors }
  },
  /** Fill the table while resting `rest` ms after each submission. */
  async trickle({ name, px, rest, sheet, grid = 'v602', times = 1 }) {
    const { a } = await setup(name), at = performance.now(), views = gridViews(GRIDS[grid])
    for (let i = 0; i < times; i++) await a.fill(views, px, { sheet, between: () => rest >= 0 && sleep(rest) })
    return { ms: performance.now() - at, errors: ready.errors }
  },
}

if (typeof document === 'undefined') onmessage = async ({ data }) => postMessage(await tests[data.test](data).catch((e) => ({ failed: String(e) })))
else {
  let worker
  const inWorker = (job) => new Promise((done, fail) => { worker ??= new Worker('./bench-page.js', { type: 'module' }); worker.onerror = (e) => fail(new Error(e.message)); worker.onmessage = (m) => done(m.data); worker.postMessage(job) })
  /** Draws a full-window picture every frame on the page's own device, `load` steps of busywork per pixel, and records the time between frames. */
  async function frames(load) {
    const device = await (await navigator.gpu.requestAdapter()).requestDevice(), canvas = document.body.appendChild(document.createElement('canvas')); canvas.width = 1920; canvas.height = 1080
    const c = canvas.getContext('webgpu'), format = navigator.gpu.getPreferredCanvasFormat(); c.configure({ device, format })
    const module = device.createShaderModule({ code: `@vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1) * 4 - 1, f32(i >> 1) * 4 - 1, 0, 1); }
      @fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f { var x = p.x; for (var i = 0; i < ${load}; i++) { x = fract(sin(x + p.y) * 43758.5); } return vec4f(x, x, x, 1); }` })
    const pipe = device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format }] } })
    let gaps = [], last, on = true; const gpu = []
    const step = (now) => { if (!on) return; if (last) gaps.push(now - last); last = now
      const e = device.createCommandEncoder(), r = e.beginRenderPass({ colorAttachments: [{ view: c.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] }); r.setPipeline(pipe); r.draw(3); r.end(); device.queue.submit([e.finish()])
      const at = performance.now(); device.queue.onSubmittedWorkDone().then(() => gpu.push(performance.now() - at)); requestAnimationFrame(step) }
    requestAnimationFrame(step)
    return { take: () => { const g = stats(gaps), late = gaps.filter((x) => x > 25).length, w = stats(gpu); gaps = []; gpu.length = 0; return { ...g, late, gpu: w } }, stop: () => { on = false; canvas.remove() } }
  }
  window.bench = async (job) => {
    if (!job.frames) return job.worker ? inWorker(job) : tests[job.test](job)
    const f = await frames(job.frames); await inWorker({ test: 'time', name: job.name, px: job.px, rounds: 1 })
    await sleep(500); f.take(); await sleep(2000); const before = f.take(), result = await inWorker(job), during = f.take(); f.stop()
    return { before, during, result }
  }
}
