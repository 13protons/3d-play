// The force table on the GPU, no canvas needed: const a = await aero(device, craft); await a.fill(views, 0.05). Runs in a page or a worker; driven by bench-gpu.mjs.
import { frame } from './views.js'

const WGSL = /* wgsl */`
struct View { u: vec3f, x: u32, v: vec3f, y: u32, w: vec3f, layer: u32, cell: vec2i, size: vec2u }
// A job sums picture 'view' for wind from 'w'. In the table w is the picture's own direction; live pictures are reused for nearby winds.
struct Job { w: vec3f, view: u32 }
struct Params { com: vec3f, px: f32, spin: vec3f, reach: f32, atlas: vec2f }
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> views: array<View>;
@group(0) @binding(2) var<storage, read> corners: array<f32>;
struct V2F { @builtin(position) at: vec4f, @location(0) @interpolate(flat) id: u32 }
@vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) n: u32) -> V2F {
  let V = views[n]; let p = vec3f(corners[i * 3], corners[i * 3 + 1], corners[i * 3 + 2]);
  let pixel = vec2f(dot(p, V.u), dot(p, V.v)) / P.px - vec2f(V.cell) + vec2f(f32(V.x), f32(V.y));
  let c = pixel / P.atlas * 2 - 1;
  return V2F(vec4f(c.x, -c.y, (dot(p, V.w) / P.reach + 1) / 2, 1), i / 3 + 1);
}
@fragment fn fs(@location(0) @interpolate(flat) id: u32) -> @location(0) u32 { return id; }

@group(0) @binding(3) var<storage, read> surface: array<vec4f>;
@group(0) @binding(4) var<storage, read> jobs: array<Job>;
@group(0) @binding(5) var<storage, read_write> sums: array<array<f32, 12>>;
@group(0) @binding(6) var ids: texture_2d_array<u32>;
@group(0) @binding(7) var depths: texture_depth_2d_array;
var<workgroup> part: array<array<vec3f, 4>, 256>;
@compute @workgroup_size(256) fn sum(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) me: u32) {
  let J = jobs[g.x]; let V = views[J.view]; let count = V.size.x * V.size.y;
  var s: array<vec3f, 4>;
  for (var i = me; i < count; i += 256) {
    let at = vec2u(i % V.size.x, i / V.size.x); let texel = at + vec2u(V.x, V.y);
    let id = textureLoad(ids, texel, V.layer, 0).r; if (id == 0) { continue; }
    var n = surface[id - 1].xyz; let seen = dot(n, V.w); if (seen < 0) { n = -n; }
    let a = (vec2f(V.cell + vec2i(at)) + 0.5) * P.px;
    let r = V.u * a.x + V.v * a.y + V.w * (textureLoad(depths, texel, V.layer, 0) * 2 - 1) * P.reach - P.com;
    // Pixel area over the picture's cosine is surface area; capped where the picture saw the surface almost edge-on.
    let area = 1 / max(abs(seen), 1e-6);
    let c = max(0, dot(n, J.w + cross(P.spin, r))); let calm = max(0, dot(n, J.w)); let t = cross(r, n);
    let wind = c * min(c * area, 4); let lee = min(calm * area, 4);
    s[0] += n * wind; s[1] += t * wind; s[2] += n * lee; s[3] += t * lee;
  }
  part[me] = s;
  workgroupBarrier();
  if (me == 0) {
    var all: array<vec3f, 4>;
    for (var i = 0u; i < 256; i++) { for (var k = 0u; k < 4; k++) { all[k] += part[i][k]; } }
    for (var k = 0u; k < 4; k++) { let scale = P.px * P.px * select(1f, -2f, k < 2); for (var c = 0u; c < 3; c++) { sums[g.x][k * 3 + c] = all[k][c] * scale; } }
  }
}
`
const U = GPUBufferUsage, T = GPUTextureUsage

/** craft: { tri, normals (x, y, z, part per triangle), hull, com } */
export async function aero(device, craft) {
  const module = device.createShaderModule({ code: WGSL })
  const wrong = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error'); if (wrong.length) throw new Error(wrong.map((m) => `${m.lineNum}: ${m.message}`).join('\n'))
  const layout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: 7, buffer: {} }, ...[1, 2, 3, 4].map((binding) => ({ binding, visibility: binding < 3 ? 5 : 4, buffer: { type: 'read-only-storage' } })),
    { binding: 5, visibility: 4, buffer: { type: 'storage' } }, { binding: 6, visibility: 4, texture: { sampleType: 'uint', viewDimension: '2d-array' } }, { binding: 7, visibility: 4, texture: { sampleType: 'depth', viewDimension: '2d-array' } }] })
  const drawLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 1, buffer: {} }, ...[1, 2].map((binding) => ({ binding, visibility: 1, buffer: { type: 'read-only-storage' } }))] })
  const [drawing, summing] = await Promise.all([
    device.createRenderPipelineAsync({ layout: device.createPipelineLayout({ bindGroupLayouts: [drawLayout] }), vertex: { module }, fragment: { module, targets: [{ format: 'r32uint' }] }, depthStencil: { format: 'depth32float', depthCompare: 'greater', depthWriteEnabled: true } }),
    device.createComputePipelineAsync({ layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module } }),
  ])
  const buffer = (data, usage) => { const b = device.createBuffer({ size: Math.max(data.byteLength, 16), usage: usage | U.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b }
  const corners = buffer(craft.tri, U.STORAGE), surface = buffer(craft.normals, U.STORAGE)
  let reach = 0; for (let i = 0; i < craft.hull.length; i += 3) reach = Math.max(reach, Math.hypot(craft.hull[i], craft.hull[i + 1], craft.hull[i + 2]) * 1.001)

  /** Textures, buffers and one reusable submission for up to `most` pictures. */
  function stage(size, layers, most, mostJobs = most) {
    const usage = T.RENDER_ATTACHMENT | T.TEXTURE_BINDING | T.COPY_SRC, ids = device.createTexture({ size: [size[0], size[1], layers], format: 'r32uint', usage }), depths = device.createTexture({ size: [size[0], size[1], layers], format: 'depth32float', usage })
    const make = (bytes, usage) => device.createBuffer({ size: bytes, usage })
    const params = make(48, U.UNIFORM | U.COPY_DST), views = make(most * 64, U.STORAGE | U.COPY_DST), jobs = make(mostJobs * 16, U.STORAGE | U.COPY_DST), sums = make(mostJobs * 48, U.STORAGE | U.COPY_SRC)
    const reads = []
    const array = { dimension: '2d-array' }, entries = [params, views, corners, surface, jobs, sums].map((b, binding) => ({ binding, resource: { buffer: b } }))
    const group = device.createBindGroup({ layout, entries: [...entries, { binding: 6, resource: ids.createView(array) }, { binding: 7, resource: depths.createView(array) }] })
    const drawGroup = device.createBindGroup({ layout: drawLayout, entries: entries.slice(0, 3) })
    return {
      ids, depths, bytes: size[0] * size[1] * layers * 8 + most * 64 + mostJobs * 112,
      setParams(px, spin = [0, 0, 0]) { device.queue.writeBuffer(params, 0, new Float32Array([...craft.com, px, ...spin, reach, ...size, 0, 0])) },
      /** Draw `rects` (if any) one layer at a time, sum `list` of { w, view }, resolve to 12 numbers per job. */
      async run(rects, list, stamps) {
        if (rects.length) {
          const data = new ArrayBuffer(rects.length * 64), f = new Float32Array(data), i = new Int32Array(data)
          rects.forEach((r, k) => { const o = k * 16; f.set(r.u, o); i[o + 3] = r.x; f.set(r.v, o + 4); i[o + 7] = r.y; f.set(r.w, o + 8); i.set([r.layer, r.i0, r.j0, r.nx, r.ny], o + 11) })
          device.queue.writeBuffer(views, 0, data)
        }
        const data = new ArrayBuffer(list.length * 16), f = new Float32Array(data), n = new Uint32Array(data)
        list.forEach((j, k) => { f.set(j.w, k * 4); n[k * 4 + 3] = j.view }); device.queue.writeBuffer(jobs, 0, data)
        const e = device.createCommandEncoder()
        for (let layer = 0, from = 0; from < rects.length; layer++) {
          let to = from; while (to < rects.length && rects[to].layer === layer) to++
          const one = { baseArrayLayer: layer, arrayLayerCount: 1, dimension: '2d' }
          const pass = e.beginRenderPass({ colorAttachments: [{ view: ids.createView(one), loadOp: 'clear', storeOp: 'store' }], depthStencilAttachment: { view: depths.createView(one), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' }, ...(stamps && !layer && { timestampWrites: { querySet: stamps, beginningOfPassWriteIndex: 0 } }) })
          pass.setPipeline(drawing); pass.setBindGroup(0, drawGroup); pass.draw(craft.tri.length / 3, to - from, 0, from); pass.end(); from = to
        }
        const read = reads.pop() ?? make(mostJobs * 48, U.MAP_READ | U.COPY_DST)
        const pass = e.beginComputePass(stamps && { timestampWrites: { querySet: stamps, endOfPassWriteIndex: 1, ...(!rects.length && { beginningOfPassWriteIndex: 0 }) } })
        pass.setPipeline(summing); pass.setBindGroup(0, group); pass.dispatchWorkgroups(list.length); pass.end()
        e.copyBufferToBuffer(sums, 0, read, 0, list.length * 48); device.queue.submit([e.finish()])
        await read.mapAsync(GPUMapMode.READ, 0, list.length * 48)
        const out = new Float32Array(read.getMappedRange(0, list.length * 48).slice()); read.unmap(); reads.push(read); return out
      },
      destroy() { for (const x of [ids, depths, params, views, jobs, sums, ...reads]) x.destroy() },
    }
  }
  /** Place pictures in rows on sheets of size [width, height]; returns them with x, y and sheet number. */
  function pack(pictures, size) {
    const order = pictures.map((p, index) => ({ ...p, index })).sort((a, b) => b.ny - a.ny)
    let x = 0, y = 0, high = 0, layer = 0
    for (const p of order) {
      if (x + p.nx > size[0]) { x = 0; y += high; high = 0 }
      if (y + p.ny > size[1]) { layer++; x = y = high = 0 }
      Object.assign(p, { x, y, layer }); x += p.nx; high = Math.max(high, p.ny)
    }
    return order
  }
  const sheetFor = (pictures, sheet) => [Math.max(sheet, ...pictures.map((p) => p.nx)), Math.max(sheet, ...pictures.map((p) => p.ny))]

  /**
   * 12 numbers per direction: windward push and twist for it, sheltered push and twist for its exact opposite.
   * One sheet per submission; `between` runs after each, so a caller can pause there. `keep` stores all sheets for reuse by later jobs.
   */
  async function fill(dirs, px, { turn = 7, sheet = 2048, between, keep = false } = {}) {
    const pictures = dirs.map((w) => frame(craft.hull, w, px, turn)), size = sheetFor(pictures, sheet), placed = pack(pictures, size), sheets = placed.at(-1).layer + 1
    const out = new Float32Array(dirs.length * 12), put = (list, got) => list.forEach((p, k) => out.set(got.subarray(k * 12, k * 12 + 12), p.index * 12))
    const s = stage(size, keep ? sheets : 1, placed.length); s.setParams(px)
    if (keep) put(placed, await s.run(placed, placed.map((p, view) => ({ w: p.w, view }))))
    else for (let k = 0; k < sheets; k++) { const list = placed.filter((p) => p.layer === k).map((p) => ({ ...p, layer: 0 })); put(list, await s.run(list, list.map((p, view) => ({ w: p.w, view })))); await between?.(k, sheets) }
    if (!keep) s.destroy()
    return { out, sheets, bytes: s.bytes, pixels: pictures.reduce((a, p) => a + p.nx * p.ny, 0), stored: keep && { stage: s, at: Object.fromEntries(placed.map((p, view) => [p.index, view])) } }
  }
  /** Draws and sums the exact directions asked for, up to `most` at a time, reusing its textures: run(dirs, spin). */
  function liveDrawer(px, most, turn = 7) {
    const cell = Math.ceil(2 * reach / px) + 2, across = Math.ceil(Math.sqrt(most)), size = [cell * across, cell * Math.ceil(most / across)], s = stage(size, 1, most)
    return { bytes: s.bytes, destroy: s.destroy, run: (dirs, spin, stamps) => {
      const placed = pack(dirs.map((w) => frame(craft.hull, w, px, turn)), size); s.setParams(px, spin)
      return s.run(placed, dirs.map((w, index) => ({ w, view: placed.findIndex((p) => p.index === index) })), stamps)
    } }
  }
  return { fill, liveDrawer }
}
