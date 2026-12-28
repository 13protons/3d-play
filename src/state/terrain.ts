import { TerrainClient } from '../sim/terrain/client'
import type { TerrainTransport } from '../sim/terrain/messages'

function startWorker(): TerrainTransport {
  const worker = new Worker(new URL('../sim/terrain/worker.ts', import.meta.url), { type: 'module' })
  return {
    post: (request) => worker.postMessage(request),
    onReply: (handler) => { worker.onmessage = (e) => handler(e.data) },
    onLost: (handler) => { worker.onerror = handler },
    close: () => worker.terminate(),
  }
}

let client: TerrainClient | null = null

/** The app's one source of ground, started on first use. */
export function terrain(): TerrainClient {
  return client ??= new TerrainClient(startWorker)
}

/** Withdraws an interest. Unlike `terrain().cancel`, it starts nothing if a view goes away after the ground is closed. */
export function cancelGround(id: string): void {
  client?.cancel(id)
}

export function closeTerrain(): void {
  client?.close()
  client = null
}
