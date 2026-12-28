import { retryDelay } from '../../sim/terrain/messages'
import type { TerrainTile } from '../../sim/terrain/messages'
import type { PackedTile } from './tileMesh'

let worker: Worker | null = null
let restarting: ReturnType<typeof setTimeout> | undefined
let losses = 0
let requests = 0
const waiting = new Map<number, { tile: TerrainTile; radius: number; done: (packed: PackedTile | null) => void }>()

function start(): Worker {
  const started = new Worker(new URL('./tileMeshWorker.ts', import.meta.url), { type: 'module' })
  started.onmessage = ({ data: { request, packed } }: MessageEvent<{ request: number; packed: PackedTile }>) => {
    losses = 0
    const { done } = waiting.get(request)!
    waiting.delete(request)
    done(packed)
  }
  started.onerror = ({ message }) => {
    console.error('Building terrain tiles failed:', message)
    stop(started)
    restarting = setTimeout(() => {
      worker = start()
      for (const [request, { tile, radius }] of waiting) worker.postMessage({ request, tile, radius })
    }, retryDelay(++losses))
  }
  return started
}

/** Events already on their way would still arrive after `terminate`. */
function stop(stopped: Worker): void {
  stopped.onmessage = stopped.onerror = null
  stopped.terminate()
}

/** `packTile` in a worker of its own, started on first use. Gives null if the worker is closed first. */
export function buildInWorker(tile: TerrainTile, radius: number, done: (packed: PackedTile | null) => void): void {
  worker ??= start()
  waiting.set(++requests, { tile, radius, done })
  worker.postMessage({ request: requests, tile, radius })
}

export function closeBuilder(): void {
  clearTimeout(restarting)
  if (worker) stop(worker)
  worker = null
  losses = 0
  const unbuilt = [...waiting.values()]
  waiting.clear()
  for (const { done } of unbuilt) done(null)
}
