/** Turns tiles into vertices: several frames' worth of work for a whole view. */
import type { TerrainTile } from '../../sim/terrain/messages'
import { packTile } from './tileMesh'

onmessage = ({ data: { request, tile, radius } }: MessageEvent<{ request: number; tile: TerrainTile; radius: number }>) => {
  const packed = packTile(tile, radius)
  postMessage({ request, packed }, { transfer: [packed.vertices.buffer] })
}
