import { TerrainClient } from '../sim/terrain/client'
import type { Vec3 } from '../sim/terrain/cube'
import type { PlacedModel, TerrainTile, TerrainTransport } from '../sim/terrain/messages'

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

/** The finest tile held in a direction. Starts nothing, like `cancelGround`. */
export function groundUnder(bodyId: string, direction: Vec3): TerrainTile | undefined {
  return client?.under(bodyId, direction)
}

/** The models that stand on a body, once known. Starts nothing, like `cancelGround`. */
export function modelsOn(bodyId: string): PlacedModel[] | undefined {
  return client?.models(bodyId)
}

/** Whether ground asked for is late because something went wrong, or no worker could be started for it. */
export function isGroundInTrouble(): boolean {
  return !client || client.error !== null
}

export function closeTerrain(): void {
  client?.close()
  client = null
}
