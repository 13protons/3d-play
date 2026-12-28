/** Terrain worker: a server behind postMessage. Builds until nothing is wanted, a tile at a time. */
import type { TerrainRequest } from './messages'
import { TerrainServer } from './server'

const server = new TerrainServer(async (path) => {
  // A request that never ends would keep its ground away for good; one that fails is tried again.
  const response = await fetch(path, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`${response.status} for ${path}`)
  return response.arrayBuffer()
}, (reply) => postMessage(reply))

let working = false
// A message to itself lets requests in between tiles. A timer would too, but waits 4 ms each time.
const next = new MessageChannel()
next.port1.onmessage = () => {
  server.step().then((more) => {
    working = more
    if (more) next.port2.postMessage(null)
  }).catch(reportError) // Reaches the client, which starts a new worker.
}

onmessage = (e: MessageEvent<TerrainRequest>) => {
  server.receive(e.data)
  if (working) return
  working = true
  next.port2.postMessage(null)
}
