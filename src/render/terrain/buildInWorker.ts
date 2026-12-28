import type { TerrainTile } from '../../sim/terrain/messages'
import type { PackedTile } from './tileMesh'

let worker: Worker | null = null
let requests = 0
const waiting = new Map<number, { tile: TerrainTile; radius: number; done: (packed: PackedTile) => void }>()

function start(): Worker {
  const started = new Worker(new URL('./tileMeshWorker.ts', import.meta.url), { type: 'module' })
  started.onmessage = ({ data: { request, packed } }: MessageEvent<{ request: number; packed: PackedTile }>) => {
    const { done } = waiting.get(request)!
    waiting.delete(request)
    done(packed)
  }
  started.onerror = () => {
    started.terminate()
    setTimeout(() => {
      worker = start()
      for (const [request, { tile, radius }] of waiting) worker.postMessage({ request, tile, radius })
    }, 1000)
  }
  return started
}

/** `packTile` in a worker of its own, started on first use and kept for the next flight. */
export function buildInWorker(tile: TerrainTile, radius: number, done: (packed: PackedTile) => void): void {
  worker ??= start()
  waiting.set(++requests, { tile, radius, done })
  worker.postMessage({ request: requests, tile, radius })
}
