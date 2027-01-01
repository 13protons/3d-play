// Saves one view as PNGs: surface (red, green = facing across and up; blue = depth), depth alone, part id. Usage: node scripts/aero/pictures.mjs <out dir> [craft] [theta] [phi] [pixel cm]
import { crc32, deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { craftNamed } from './craft.mjs'
import { draw, normals } from './cpu.mjs'
import { toward } from './views.js'
const [dir, name = 'rocket', theta = 55, phi = 30, cm = 2] = process.argv.slice(2), c = craftNamed(name), n = normals(c.tri), p = draw(c, toward(+theta, +phi), cm / 100, 7)
function png(file, colour) {
  const rows = Buffer.alloc(p.ny * (p.nx * 3 + 1))
  for (let y = 0; y < p.ny; y++) for (let x = 0; x < p.nx; x++) { const i = (p.ny - 1 - y) * p.nx + x; if (p.near[i]) rows.set(colour(p.near[i] - 1, i).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255)), y * (p.nx * 3 + 1) + 1 + x * 3) }
  const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(b)); return Buffer.concat([len, b, crc]) }
  const head = Buffer.alloc(13); head.writeUInt32BE(p.nx, 0); head.writeUInt32BE(p.ny, 4); head.set([8, 2, 0, 0, 0], 8)
  writeFileSync(`${dir}/${name}-${file}.png`, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]))
  console.log(`${dir}/${name}-${file}.png`, `${p.nx} x ${p.ny}`)
}
let lo = Infinity, hi = -Infinity; p.near.forEach((id, i) => { if (id) { lo = Math.min(lo, p.zn[i]); hi = Math.max(hi, p.zn[i]) } })
const depth = (i) => (p.zn[i] - lo) / (hi - lo), facing = (t, a) => { const s = [0, 1, 2].reduce((v, k) => v + n[t * 3 + k] * p.w[k], 0) < 0 ? -1 : 1; return s * (n[t * 3] * a[0] + n[t * 3 + 1] * a[1] + n[t * 3 + 2] * a[2]) / 2 + 0.5 }
png('surface', (t, i) => [facing(t, p.u), facing(t, p.v), depth(i)])
png('depth', (t, i) => Array(3).fill(0.1 + 0.9 * depth(i)))
png('parts', (t) => [0, 1 / 3, 2 / 3].map((o) => 0.55 + 0.45 * Math.cos(2 * Math.PI * (c.part[t] * 0.382 + o))))
