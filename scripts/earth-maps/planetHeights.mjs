// The ground as the game makes it, hills and all, on a grid of the whole planet for planetPicture.py.
// Water is 0 or below: 0 at sea, and inland its surface with a minus sign.
// node scripts/earth-maps/planetHeights.mjs <out.f32> <width> <first row> <end row, left out>
// Rows from the north pole, longitude -180 first; a part of the rows at a time, so that several can run at once. planetPicture.py wants width 8192, rows 0 to 4096.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { rolldown } from 'rolldown'

const [out, ...numbers] = process.argv.slice(2)
const [width, first, last] = numbers.map(Number)
const folder = mkdtempSync(join(tmpdir(), 'planet-'))
const load = async (name) => {
  const bundle = await rolldown({ input: `src/sim/terrain/${name}.ts`, platform: 'node' })
  await bundle.write({ file: join(folder, `${name}.mjs`), format: 'esm' })
  return import(pathToFileURL(join(folder, `${name}.mjs`)).href)
}
const { openGround } = await load('ground')
const { tileAt } = await load('cube')
rmSync(folder, { recursive: true })

const manifest = JSON.parse(readFileSync('public/data/bodies/earth/manifest.json', 'utf8'))
const ground = await openGround('earth', manifest, async (path) => new Uint8Array(readFileSync(`public${path}`)).buffer)
// Fine enough for the two largest sizes of hills, which are the mountains.
const FEATURE = 3840
const LEVEL = 5
const ready = new Set()
const heights = new Float32Array(width * (last - first))
for (let row = first; row < last; row++) {
  const latitude = Math.PI / 2 - ((row + 0.5) / (width / 2)) * Math.PI
  for (let column = 0; column < width; column++) {
    const longitude = ((column + 0.5) / width) * 2 * Math.PI - Math.PI
    const direction = [Math.cos(latitude) * Math.cos(longitude), Math.sin(latitude), -Math.cos(latitude) * Math.sin(longitude)]
    const { face, x, y } = tileAt('earth', direction, LEVEL)
    const key = `${face}-${x}-${y}`
    if (!ready.has(key)) {
      await ground.prepare({ bodyId: 'earth', face, lod: LEVEL, x, y }, FEATURE)
      ready.add(key)
    }
    const { surface, above } = ground.wet(direction, FEATURE)
    heights[(row - first) * width + column] = above < 0 ? -surface : surface
  }
}
writeFileSync(out, heights)
