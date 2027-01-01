/** The same as measure.ts with shaders, many times faster: draws the pictures many to a sheet, and adds up each in a compute shader. */
import { frameOf, OPPOSITE, pixelFor, type Frame } from './measure'
import { COLUMNS, VIEWS } from './table'

/** Pixels along a sheet, which holds as many pictures as fit and is used again and again. */
const SHEET = 2048
/** Triangles drawn in one go at most, or the game's own frames would wait for the card. */
const MOST_TRIANGLES = 2_000_000
/** Milliseconds to leave the card to the game between two sheets. */
const REST = 4

/** `back` holds the 8 numbers of the sheltered side, for wind from the other side. */
const SHADERS = /* wgsl */`
struct View { right: vec3f, x: u32, up: vec3f, y: u32, wind: vec3f, width: u32, left: i32, bottom: i32, height: u32, unused: u32 }
struct Params { pixel: f32, reach: f32, sheet: f32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> views: array<View>;
@group(0) @binding(2) var<storage, read> corners: array<f32>;

fn corner(i: u32) -> vec3f { return vec3f(corners[i * 3], corners[i * 3 + 1], corners[i * 3 + 2]); }

struct Drawn { @builtin(position) at: vec4f, @location(0) @interpolate(flat) id: u32 }
@vertex fn place(@builtin(vertex_index) i: u32, @builtin(instance_index) n: u32) -> Drawn {
  let view = views[n];
  let p = corner(i);
  let pixel = vec2f(dot(p, view.right), dot(p, view.up)) / params.pixel - vec2f(f32(view.left), f32(view.bottom)) + vec2f(f32(view.x), f32(view.y));
  let clip = pixel / params.sheet * 2 - 1;
  return Drawn(vec4f(clip.x, -clip.y, (dot(p, view.wind) / params.reach + 1) / 2, 1), i / 3 + 1);
}
@fragment fn paint(@location(0) @interpolate(flat) id: u32) -> @location(0) u32 { return id; }

struct Sums { front: array<f32, 26>, back: array<f32, 8> }
@group(0) @binding(3) var<storage, read_write> sums: array<Sums>;
@group(0) @binding(4) var ids: texture_2d<u32>;
@group(0) @binding(5) var depths: texture_depth_2d;
var<workgroup> shares: array<Sums, 64>;
@compute @workgroup_size(64) fn add(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) me: u32) {
  let view = views[group.x];
  let area = params.pixel * params.pixel;
  var own: Sums;
  for (var i = me; i < view.width * view.height; i += 64) {
    let at = vec2u(i % view.width, i / view.width);
    let texel = at + vec2u(view.x, view.y);
    let id = textureLoad(ids, texel, 0).r;
    if (id == 0) { continue; }
    let a = corner(id * 3 - 3);
    var normal = normalize(cross(corner(id * 3 - 2) - a, corner(id * 3 - 1) - a));
    if (dot(normal, view.wind) < 0) { normal = -normal; }
    let facing = dot(normal, view.wind);
    let flat = (vec2f(f32(view.left), f32(view.bottom)) + vec2f(at) + 0.5) * params.pixel;
    let place = view.right * flat.x + view.up * flat.y + view.wind * (textureLoad(depths, texel, 0) * 2 - 1) * params.reach;
    let twist = cross(place, normal);
    let way = array<f32, 6>(normal.x, normal.y, normal.z, twist.x, twist.y, twist.z);
    // As measure.ts says.
    for (var k = 0u; k < 6; k++) {
      own.front[k] -= 2 * area * facing * way[k];
      own.back[k] += area * way[k];
      for (var axis = 0u; axis < 3; axis++) { own.front[6 + 6 * axis + k] -= 4 * area * way[k] * twist[axis]; }
    }
    own.front[24] -= 2 * area * facing * place.y * normal.z;
    own.front[25] += 2 * area * facing * place.x * normal.z;
    own.back[6] += area * place.y * normal.z;
    own.back[7] -= area * place.x * normal.z;
  }
  shares[me] = own;
  workgroupBarrier();
  if (me == 0) {
    var all: Sums;
    for (var i = 0u; i < 64; i++) {
      for (var k = 0u; k < 26; k++) { all.front[k] += shares[i].front[k]; }
      for (var k = 0u; k < 8; k++) { all.back[k] += shares[i].back[k]; }
    }
    sums[group.x] = all;
  }
}
`

interface Placed extends Frame { view: number; x: number; y: number }

/** Pictures in rows, tallest first, on as many sheets as they need. */
function onSheets(frames: Frame[], size: number, most: number): Placed[][] {
  const sheets: Placed[][] = []
  let [x, y, row] = [0, 0, 0]
  for (const { frame, view } of frames.map((frame, view) => ({ frame, view })).sort((a, b) => b.frame.height - a.frame.height)) {
    if (x + frame.width > size) [x, y, row] = [0, y + row, 0]
    if (!sheets.length || y + frame.height > size || sheets[sheets.length - 1].length >= most) {
      sheets.push([]);
      [x, y, row] = [0, 0, 0]
    }
    sheets[sheets.length - 1].push({ ...frame, view, x, y })
    x += frame.width
    row = Math.max(row, frame.height)
  }
  return sheets
}

/** Like `measure`. Rejects if the card cannot, for the caller to fall back on that. */
export async function measureGpu(device: GPUDevice, triangles: Float32Array<ArrayBuffer>, pixel = pixelFor(triangles)): Promise<Float32Array<ArrayBuffer>> {
  const table = new Float32Array(VIEWS.length * COLUMNS)
  if (!triangles.length) return table
  device.pushErrorScope('validation')
  device.pushErrorScope('out-of-memory')
  const frames = VIEWS.map((wind) => frameOf(triangles, wind, pixel))
  const size = Math.max(SHEET, ...frames.map(({ width, height }) => Math.max(width, height)))
  const sheets = onSheets(frames, size, Math.max(1, Math.floor(MOST_TRIANGLES * 9 / triangles.length)))
  const most = Math.max(...sheets.map((sheet) => sheet.length))
  let reach = 0
  for (let i = 0; i < triangles.length; i += 3) reach = Math.max(reach, 1.001 * Math.hypot(triangles[i], triangles[i + 1], triangles[i + 2]))

  const module = device.createShaderModule({ code: SHADERS })
  const { VERTEX, COMPUTE } = GPUShaderStage
  const layout = (entries: GPUBindGroupLayoutEntry[]) => device.createBindGroupLayout({ entries })
  const shared = (visibility: number): GPUBindGroupLayoutEntry[] => [
    { binding: 0, visibility, buffer: {} },
    { binding: 1, visibility, buffer: { type: 'read-only-storage' } },
    { binding: 2, visibility, buffer: { type: 'read-only-storage' } },
  ]
  const drawLayout = layout(shared(VERTEX))
  const addLayout = layout([
    ...shared(COMPUTE),
    { binding: 3, visibility: COMPUTE, buffer: { type: 'storage' } },
    { binding: 4, visibility: COMPUTE, texture: { sampleType: 'uint' } },
    { binding: 5, visibility: COMPUTE, texture: { sampleType: 'depth' } },
  ])
  const [drawing, adding] = await Promise.all([
    device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [drawLayout] }),
      vertex: { module },
      fragment: { module, targets: [{ format: 'r32uint' }] },
      depthStencil: { format: 'depth32float', depthCompare: 'greater', depthWriteEnabled: true },
    }),
    device.createComputePipelineAsync({ layout: device.createPipelineLayout({ bindGroupLayouts: [addLayout] }), compute: { module } }),
  ])

  const { STORAGE, UNIFORM, COPY_DST, COPY_SRC, MAP_READ } = GPUBufferUsage
  const bytes = most * COLUMNS * 4
  const params = device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST })
  const views = device.createBuffer({ size: most * 64, usage: STORAGE | COPY_DST })
  const corners = device.createBuffer({ size: triangles.byteLength, usage: STORAGE | COPY_DST })
  const sums = device.createBuffer({ size: bytes, usage: STORAGE | COPY_SRC })
  const answer = device.createBuffer({ size: bytes, usage: MAP_READ | COPY_DST })
  const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
  const ids = device.createTexture({ size: [size, size], format: 'r32uint', usage })
  const depths = device.createTexture({ size: [size, size], format: 'depth32float', usage })
  try {
    device.queue.writeBuffer(params, 0, new Float32Array([pixel, reach, size]))
    device.queue.writeBuffer(corners, 0, triangles)
    const buffers = [params, views, corners].map((buffer, binding) => ({ binding, resource: { buffer } }))
    const drawGroup = device.createBindGroup({ layout: drawLayout, entries: buffers })
    const addGroup = device.createBindGroup({
      layout: addLayout,
      entries: [...buffers, { binding: 3, resource: { buffer: sums } }, { binding: 4, resource: ids.createView() }, { binding: 5, resource: depths.createView() }],
    })
    for (const sheet of sheets) {
      const data = new ArrayBuffer(sheet.length * 64)
      const [floats, whole] = [new Float32Array(data), new Int32Array(data)]
      sheet.forEach(({ right, up, view, x, y, left, bottom, width, height }, i) => {
        floats.set(right, i * 16)
        floats.set(up, i * 16 + 4)
        floats.set(VIEWS[view], i * 16 + 8)
        whole[i * 16 + 3] = x
        whole[i * 16 + 7] = y
        whole.set([width, left, bottom, height], i * 16 + 11)
      })
      device.queue.writeBuffer(views, 0, data)
      const encoder = device.createCommandEncoder()
      const draw = encoder.beginRenderPass({
        colorAttachments: [{ view: ids.createView(), loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: depths.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
      })
      draw.setPipeline(drawing)
      draw.setBindGroup(0, drawGroup)
      draw.draw(triangles.length / 3, sheet.length)
      draw.end()
      const add = encoder.beginComputePass()
      add.setPipeline(adding)
      add.setBindGroup(0, addGroup)
      add.dispatchWorkgroups(sheet.length)
      add.end()
      encoder.copyBufferToBuffer(sums, 0, answer, 0, sheet.length * COLUMNS * 4)
      device.queue.submit([encoder.finish()])
      await answer.mapAsync(GPUMapMode.READ)
      const found = new Float32Array(answer.getMappedRange())
      sheet.forEach(({ view }, i) => {
        const from = i * COLUMNS
        table.set(found.subarray(from, from + 6), view * COLUMNS)
        table.set(found.subarray(from + 6, from + 24), view * COLUMNS + 12)
        table.set(found.subarray(from + 24, from + 26), view * COLUMNS + 30)
        table.set(found.subarray(from + 26, from + 32), OPPOSITE[view] * COLUMNS + 6)
        table.set(found.subarray(from + 32, from + 34), OPPOSITE[view] * COLUMNS + 32)
      })
      answer.unmap()
      await new Promise((resolve) => setTimeout(resolve, REST))
    }
  } finally {
    for (const one of [params, views, corners, sums, answer, ids, depths]) one.destroy()
  }
  const wrong = [await device.popErrorScope(), await device.popErrorScope()].find(Boolean)
  if (wrong) throw new Error(wrong.message)
  return table
}
