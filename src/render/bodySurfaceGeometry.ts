import { BufferAttribute, BufferGeometry } from 'three'
import { CUBE_FACES } from '../sim/terrain/cube'
import { generateTerrainTile } from './terrain/generatedTileSource'
import type { TerrainTileData } from './terrain/generatedTileSource'

// LOD 3 (8×8 tiles per cube face) gives a smooth planet silhouette from orbit before
// the adaptive terrain tiles take over up close; LOD 1 was visibly faceted.
const FALLBACK_SURFACE_LOD = 3
const fallbackGeometryDataCache = new Map<string, TerrainTileData>()

export function cachedBodySurfaceGeometryData(
  bodyRadius: number,
  lod = FALLBACK_SURFACE_LOD,
): TerrainTileData {
  const key = `${bodyRadius}:${lod}`
  const cached = fallbackGeometryDataCache.get(key)
  if (cached) return cached
  const generated = generateBodySurfaceGeometryData(bodyRadius, lod)
  fallbackGeometryDataCache.set(key, generated)
  return generated
}

export function generateBodySurfaceGeometryData(
  bodyRadius: number,
  lod: number,
): TerrainTileData {
  const tiles = CUBE_FACES.flatMap((face) => {
    const count = 2 ** lod
    const faceTiles: TerrainTileData[] = []
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) {
        faceTiles.push(generateTerrainTile({ bodyId: 'body-surface', face, lod, x, y }, bodyRadius))
      }
    }
    return faceTiles
  })

  return mergeTerrainTileData(tiles)
}

export function mergeTerrainTileData(tiles: TerrainTileData[]): TerrainTileData {
  let positionLength = 0
  let normalLength = 0
  let uvLength = 0
  let indexLength = 0
  for (const tile of tiles) {
    positionLength += tile.positions.length
    normalLength += tile.normals.length
    uvLength += tile.uvs.length
    indexLength += tile.indices.length
  }
  const positions = new Float32Array(positionLength)
  const normals = new Float32Array(normalLength)
  const uvs = new Float32Array(uvLength)
  const indices = new Uint32Array(indexLength)

  let positionOffset = 0
  let normalOffset = 0
  let uvOffset = 0
  let indexOffset = 0
  let vertexOffset = 0
  for (const tile of tiles) {
    positions.set(tile.positions, positionOffset)
    normals.set(tile.normals, normalOffset)
    uvs.set(tile.uvs, uvOffset)
    for (let i = 0; i < tile.indices.length; i++) {
      indices[indexOffset + i] = tile.indices[i] + vertexOffset
    }
    positionOffset += tile.positions.length
    normalOffset += tile.normals.length
    uvOffset += tile.uvs.length
    indexOffset += tile.indices.length
    vertexOffset += tile.positions.length / 3
  }

  return { positions, normals, uvs, indices }
}

export function createBodySurfaceGeometry(
  bodyRadius: number,
  lod = FALLBACK_SURFACE_LOD,
): BufferGeometry {
  const surface = cachedBodySurfaceGeometryData(bodyRadius, lod)
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(surface.positions, 3))
  geometry.setAttribute('normal', new BufferAttribute(surface.normals, 3))
  geometry.setAttribute('uv', new BufferAttribute(surface.uvs, 2))
  geometry.setIndex(new BufferAttribute(surface.indices, 1))
  return geometry
}
