/** Keeps measured tables in the browser, so that a craft flown before is not measured again. */
import { COLUMNS, VIEWS } from './table'

/** Raise this when a shape measures differently than before: in measure.ts, measureGpu.ts, or the views and columns of table.ts. */
export const VERSION = 3
/** About 80 kB each. */
const MOST = 100

/** The table saved for a shape, or else what `measure` gives, which is then saved. Without storage it always measures. */
export async function savedOr(triangles: Float32Array<ArrayBuffer>, measure: () => Promise<Float32Array<ArrayBuffer>>): Promise<Float32Array<ArrayBuffer>> {
  // Missing, or refusing, on pages without https and in some private windows.
  const cache = await globalThis.caches?.open('air-tables').catch(() => undefined)
  if (!cache) return measure()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', triangles))
  const key = `/air-tables/${VERSION}/${Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
  const saved = await cache.match(key).then((found) => found?.arrayBuffer()).catch(() => undefined)
  if (saved?.byteLength === VIEWS.length * COLUMNS * 4) return new Float32Array(saved)

  const table = await measure()
  try {
    await cache.put(key, new Response(table))
    const keys = await cache.keys()
    await Promise.all(keys.slice(0, Math.max(0, keys.length - MOST)).map((old) => cache.delete(old)))
  } catch (error) {
    console.warn('The measured craft could not be saved, and is measured again next time.', error)
  }
  return table
}
