import { tileKey } from '../../sim/terrain/cube'
import type { TerrainTileId } from './types'

export { tileChildren as terrainTileChildren } from '../../sim/terrain/cube'

export function terrainTileKey(id: TerrainTileId): string {
  // These tiles are bare spheres, so there is no map data to version.
  return tileKey(id, 'sphere')
}

export function terrainTileColumnCount(lod: number): number {
  return 2 ** Math.max(0, lod)
}

export function wrapTerrainTileX(x: number, lod: number): number {
  const count = terrainTileColumnCount(lod)
  return ((x % count) + count) % count
}

export function clampTerrainTileY(y: number, lod: number): number {
  const count = terrainTileColumnCount(lod)
  return Math.min(count - 1, Math.max(0, y))
}
