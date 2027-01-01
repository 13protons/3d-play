// The lakes that the world itself has, as circles that overlap, for rivers.mjs and lakes.mjs.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const RADIUS = 6_371_000
/** Metres; more than half the way between two cells, but little enough for the server's own cells. */
const LARGEST = 17_000

/** Metres of the lake at the end of a river that wide: enough to hold its last bend, wherever that swings. */
export const lakeRadius = (width) => Math.max(2500, 14 * width)

/** A few of the world's values for each of its cells, and `at`, which turns a cell into the game's direction. */
export function readWorld(folder, padLongitude, names) {
  const { fields } = JSON.parse(readFileSync(join(folder, 'graph.json'), 'utf8'))
  const raw = new Float32Array(new Uint8Array(readFileSync(join(folder, 'fields.f32'))).buffer)
  const world = {}
  let start = 0
  for (const [name, count] of Object.entries(fields)) {
    if (name === 'xyz' || names.includes(name)) world[name] = raw.subarray(start, start + count)
    start += count
  }
  const turn = ((180 - padLongitude) * Math.PI) / 180
  world.at = (cell) => {
    const [x, y, z] = world.xyz.subarray(cell * 3, cell * 3 + 3)
    const [flat, lon] = [Math.hypot(x, z), Math.atan2(z, x) + turn]
    return [flat * Math.cos(lon), y, -flat * Math.sin(lon)]
  }
  return world
}

/** Lakes that lie above the sea; ground under it is flooded anyway. */
export function mappedLakes(folder, padLongitude) {
  const { lake_mask: mask, lake_level_m: level, at } = readWorld(folder, padLongitude, ['lake_mask', 'lake_level_m'])
  const lakes = []
  for (let cell = 0; cell < mask.length; cell++) if (mask[cell] > 0 && level[cell] > 5) lakes.push({ at: at(cell), level: level[cell], radius: LARGEST })
  // As wide as the way to the nearest cell needs, which for a lake of one cell is not known here.
  return lakes.map((lake) => {
    const next = Math.min(...lakes.filter((other) => other !== lake && other.level === lake.level).map((other) => Math.hypot(...lake.at.map((v, k) => v - other.at[k])) * RADIUS))
    return { ...lake, radius: Math.min(LARGEST, Math.max(9000, next * 0.6)) }
  })
}
