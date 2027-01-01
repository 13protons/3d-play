// Test shapes for the aero tables: craftNamed('rocket') gives { tri, part, hull, com } in metres, nose along +z. Used by the other scripts here.
import { readFileSync } from 'node:fs'
import { Vector3, Matrix4, Quaternion } from 'three'
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js'

const PARTS = new URL('../../public/models/parts/', import.meta.url)

/** Triangle corners (x, y, z, ...) of one part file, in the part's own frame. */
function glb(name) {
  const b = readFileSync(new URL(`${name}.glb`, PARTS)), n = b.readUInt32LE(12)
  const j = JSON.parse(b.subarray(20, 20 + n)), bin = b.subarray(28 + n), out = []
  const read = (i) => {
    const a = j.accessors[i], view = j.bufferViews[a.bufferView], width = { SCALAR: 1, VEC3: 3 }[a.type]
    const T = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array }[a.componentType]
    const size = T.BYTES_PER_ELEMENT, stride = view.byteStride ?? width * size, at = (view.byteOffset ?? 0) + (a.byteOffset ?? 0)
    const o = new T(a.count * width)
    for (let k = 0; k < a.count; k++) o.set(new T(new Uint8Array(bin.subarray(at + k * stride, at + k * stride + width * size)).buffer), k * width)
    return o
  }
  const walk = (i, parent) => {
    const d = j.nodes[i]
    // The part files place their collars and engine bell with `matrix`, not translation/rotation/scale.
    const own = d.matrix ? new Matrix4().fromArray(d.matrix)
      : new Matrix4().compose(new Vector3(...(d.translation ?? [0, 0, 0])), new Quaternion(...(d.rotation ?? [0, 0, 0, 1])), new Vector3(...(d.scale ?? [1, 1, 1])))
    const m = parent.clone().multiply(own)
    if (d.mesh !== undefined) for (const p of j.meshes[d.mesh].primitives) {
      const P = read(p.attributes.POSITION), v = new Vector3()
      for (const k of read(p.indices)) out.push(...v.fromArray(P, k * 3).applyMatrix4(m).toArray())
    }
    for (const c of d.children ?? []) walk(c, m)
  }
  for (const r of j.scenes[j.scene ?? 0].nodes) walk(r, new Matrix4())
  return out
}

const shift = (t, x, y, z) => t.map((v, i) => v + [x, y, z][i % 3])

/** Surface of revolution about z through [radius, z] points; radius 0 closes an end. */
export function lathe(profile, sides, x = 0, y = 0, z = 0) {
  const o = [], P = (i, [r, h]) => [x + r * Math.cos(i / sides * 2 * Math.PI), y + r * Math.sin(i / sides * 2 * Math.PI), z + h]
  for (let k = 1; k < profile.length; k++) for (let i = 0; i < sides; i++) {
    const a = P(i, profile[k - 1]), b = P(i + 1, profile[k - 1]), c = P(i + 1, profile[k]), d = P(i, profile[k])
    if (profile[k - 1][0]) o.push(...a, ...b, ...c)
    if (profile[k][0]) o.push(...a, ...c, ...d)
  }
  return o
}
export const can = (r, len, sides, x, y, z) => lathe([[0, -len / 2], [r, -len / 2], [r, len / 2], [0, len / 2]], sides, x, y, z)

/** Box with its corners at lo and hi. */
export function box(lo, hi) {
  const o = [], c = (i) => [0, 1, 2].map((k) => (i >> k & 1 ? hi : lo)[k])
  for (const [a, b, d, e] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) o.push(...c(a), ...c(b), ...c(d), ...c(a), ...c(d), ...c(e))
  return o
}

export function craft(parts, com = [0, 0, 0]) {
  const tri = Float32Array.from(parts.flat()), part = new Uint32Array(tri.length / 9)
  let at = 0
  parts.forEach((p, i) => { part.fill(i + 1, at, at += p.length / 9) })
  const t = performance.now()
  return { tri, part, com, hull: hullPoints(tri), hullMs: performance.now() - t }
}

/** Corners of the convex hull: enough to find any view's outline box without visiting every triangle. */
function hullPoints(tri) {
  const seen = new Map()
  for (let i = 0; i < tri.length; i += 3) seen.set(`${tri[i].toFixed(4)},${tri[i + 1].toFixed(4)},${tri[i + 2].toFixed(4)}`, i)
  const points = [...seen.values()].map((i) => new Vector3(tri[i], tri[i + 1], tri[i + 2]))
  const hull = new ConvexHull().setFromPoints(points), keep = new Set()
  for (const f of hull.faces) { let e = f.edge; do { keep.add(e.head().point); e = e.next } while (e !== f.edge) }
  return Float32Array.from([...keep].flatMap((p) => p.toArray()))
}

// 4 stages of 25 parts: a core stack of 5 and four stacks around it, 60 m tall. Same made-up rocket as the first prototype.
const hundred = (sides, rings, stages = 4) => {
  const parts = []
  for (let s = 4 - stages; s < 4; s++) for (let k = 0; k < 5; k++) for (let i = 0; i < 5; i++) {
    const wall = Array.from({ length: rings + 1 }, (_, j) => [1.4 * (1 + 0.04 * Math.sin(j * 2)), 3 * (j / rings - 0.5)])
    parts.push(lathe([[0, -1.5], ...wall, [0, 1.5]], sides, k ? 3 * Math.cos(k * Math.PI / 2) : 0, k ? 3 * Math.sin(k * Math.PI / 2) : 0, s * 15 + i * 3))
  }
  return craft(parts, [0, 0, (4 - stages) * 15 + 20])
}

const winged = (thick, wings = true) => craft([
  lathe([[0, -6], [1, -6], [1, 6], [0, 9]], 48),
  ...(wings ? [
    box([0.9, -thick / 2, -4], [5.9, thick / 2, 0]), box([-5.9, -thick / 2, -4], [-0.9, thick / 2, 0]),
    box([-thick / 2, 0.9, -6], [thick / 2, 3.4, -4]),
    box([0.9, -thick / 2, -6], [2.9, thick / 2, -4.6]), box([-2.9, -thick / 2, -6], [-0.9, thick / 2, -4.6]),
  ] : []),
], [0, 0, 0])

const sphereProfile = Array.from({ length: 257 }, (_, i) => [i % 256 ? 2 * Math.sin(i / 256 * Math.PI) : 0, -2 * Math.cos(i / 256 * Math.PI)])

const shapes = {
  // Placement and centre of mass (full tanks) from public/data/scenarios/two-stage-ascent.json.
  rocket: () => craft([glb('booster'), shift(glb('upper'), 0, 0, 10), shift(glb('capsule'), 0, 0, 16)], [0, 0, 2.6]),
  upper: () => craft([shift(glb('upper'), 0, 0, 10), shift(glb('capsule'), 0, 0, 16)], [0, 0, 10.2]),
  hundred: () => hundred(48, 29),
  hundredSimple: () => hundred(16, 5),
  ...Object.fromEntries([1, 2, 3].map((n) => [`hundred${n}`, () => hundred(48, 29, n)])),
  long: () => craft([
    can(4.5, 65, 64, 0, 0, 0), ...[-24, -8, 8, 24].map((z) => can(4.6, 0.3, 64, 0, 0, z)), can(3.6, 25, 64, 0, 0, 45), lathe([[3.6, 57.5], [3.3, 62], [2.2, 66], [0, 68]], 64),
    ...[[2, 2], [-2, 2], [-2, -2], [2, -2]].map(([x, y]) => lathe([[0.7, 0], [1.1, -1], [1.6, -3]], 32, x, y, -32.5)),
  ], [0, 0, 5]),
  winged: () => winged(0.1),
  winged3cm: () => winged(0.03),
  wingless: () => winged(0.1, false),
  sphere: () => craft([lathe(sphereProfile, 512)], [0, 0, 3]),
  cylinder: () => craft([can(1.5, 10, 512, 0, 0, 0)], [0, 0, 3]),
  tube: () => craft([lathe([[1.5, -5], [1.5, 5]], 512)], [0, 0, 3]),
  plate: () => craft([box([-2, -1.5, -0.0005], [2, 1.5, 0.0005])], [1, 0, 0]),
  // One 2 m ball-sized can hiding another: inner faces are neither nearest nor farthest.
  tandem: () => craft([can(1, 2, 64, 0, 0, 0), can(1, 2, 64, 6, 0, 0)], [3, 0, 0]),
}
export const craftNamed = (name) => shapes[name]()
