import type { CubeFace, TileId, Vec3 } from '../../sim/terrain/cube'

export type { Vec3 }
export type TerrainCubeFace = CubeFace
export type TerrainTileId = TileId

export interface TerrainTileData {
  id: TerrainTileId
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  indices: Uint32Array
  minHeight: number
  maxHeight: number
}

export interface TerrainTileRequestContext {
  bodyRadius: number
}

export interface TerrainTileSource {
  getTile(id: TerrainTileId, context: TerrainTileRequestContext): Promise<TerrainTileData>
}
