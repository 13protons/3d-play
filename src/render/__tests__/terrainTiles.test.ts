import { describe, expect, it } from 'vitest'
import { generateTerrainTile } from '../terrain/generatedTileSource'
import {
  cachedBodySurfaceGeometryData,
  createBodySurfaceGeometry,
  generateBodySurfaceGeometryData,
  mergeTerrainTileData,
} from '../bodySurfaceGeometry'
import { showsTerrainTiles } from '../terrain/terrainLodPolicy'

describe('showsTerrainTiles', () => {
  const halfHeight = Math.tan((50 / 2) * Math.PI / 180)

  it('shows Moon terrain in craft view from 350 km and from 5000 km', () => {
    const moon = 1_737_400
    for (const altitude of [350_000, 5_000_000]) {
      expect(showsTerrainTiles(moon, moon + altitude, halfHeight, true)).toBe(true)
    }
  })

  it('leaves a body to its far sphere when its radius fills under 4% of half the screen', () => {
    expect(showsTerrainTiles(4.01, 100 / halfHeight, halfHeight, true)).toBe(true)
    expect(showsTerrainTiles(3.99, 100 / halfHeight, halfHeight, true)).toBe(false)
  })

  it('leaves a body without terrain to its far sphere sooner', () => {
    expect(showsTerrainTiles(12.01, 100 / halfHeight, halfHeight, false)).toBe(true)
    expect(showsTerrainTiles(11.99, 100 / halfHeight, halfHeight, false)).toBe(false)
  })
})

describe('generateTerrainTile', () => {
  it('returns serializable spherical tile geometry on the requested body radius', () => {
    const tile = generateTerrainTile({
      bodyId: 'earth',
      face: 'px',
      lod: 2,
      x: 2,
      y: 1,
    }, 100)

    expect(tile.positions).toBeInstanceOf(Float32Array)
    expect(tile.normals).toBeInstanceOf(Float32Array)
    expect(tile.indices).toBeInstanceOf(Uint32Array)

    const firstRadius = Math.hypot(tile.positions[0], tile.positions[1], tile.positions[2])
    expect(firstRadius).toBeCloseTo(100, 4)
  })

  it('projects cube-face tile vertices onto the requested sphere', () => {
    const tile = generateTerrainTile({
      bodyId: 'earth',
      face: 'pz',
      lod: 1,
      x: 1,
      y: 0,
    }, 250)

    for (let i = 0; i < tile.positions.length; i += 3) {
      expect(Math.hypot(
        tile.positions[i],
        tile.positions[i + 1],
        tile.positions[i + 2],
      )).toBeCloseTo(250, 3)
    }
  })

  it('uses the same equirectangular orientation as sphereGeometry textures', () => {
    const tile = generateTerrainTile({
      bodyId: 'earth',
      face: 'pz',
      lod: 0,
      x: 0,
      y: 0,
    }, 100)

    const rowStride = 9
    const center = ((Math.floor(rowStride / 2) * rowStride) + Math.floor(rowStride / 2)) * 2

    expect(tile.uvs[center]).toBeCloseTo(0.25, 6)
    expect(tile.uvs[center + 1]).toBeCloseTo(0.5, 6)
  })

  // Textures load with flipY, so v = 1 is the picture's top row.
  it.each([
    ['north pole', 'py', 40, 1],
    ['south pole', 'ny', 40, 0],
    ['45 degrees north', 'pz', 4, 0.75],
  ] as const)('samples the right texture row at the %s', (_name, face, vertex, v) => {
    const tile = generateTerrainTile({ bodyId: 'earth', face, lod: 0, x: 0, y: 0 }, 100)

    expect(tile.uvs[vertex * 2 + 1]).toBeCloseTo(v, 6)
  })

  it('uses terrain tile UVs for the fallback body surface geometry', () => {
    const terrainTile = generateTerrainTile({
      bodyId: 'earth',
      face: 'pz',
      lod: 0,
      x: 0,
      y: 0,
    }, 100)
    const fallbackSurface = generateBodySurfaceGeometryData(100, 0)

    const terrainCenter = ((4 * 9) + 4) * 2
    const fallbackPzOffset = 4 * 81 * 2
    const fallbackCenter = fallbackPzOffset + terrainCenter

    expect(fallbackSurface.uvs[fallbackCenter]).toBeCloseTo(terrainTile.uvs[terrainCenter], 6)
    expect(fallbackSurface.uvs[fallbackCenter + 1]).toBeCloseTo(terrainTile.uvs[terrainCenter + 1], 6)
  })

  it('reuses cached fallback surface data without sharing BufferGeometry instances', () => {
    // Explicit low LOD: this exercises the cache (keyed by radius:lod), not the sphere
    // resolution, so keep it cheap and independent of the production fallback LOD.
    const firstData = cachedBodySurfaceGeometryData(100, 1)
    const secondData = cachedBodySurfaceGeometryData(100, 1)
    const firstGeometry = createBodySurfaceGeometry(100, 1)
    const secondGeometry = createBodySurfaceGeometry(100, 1)

    expect(secondData).toBe(firstData)
    expect(secondGeometry).not.toBe(firstGeometry)
    expect(secondGeometry.getAttribute('position').array).toBe(firstGeometry.getAttribute('position').array)
  })

  it('keeps equirectangular u coordinates continuous inside seam-crossing tiles', () => {
    const tile = generateTerrainTile({
      bodyId: 'earth',
      face: 'nx',
      lod: 4,
      x: 7,
      y: 8,
    }, 100)

    const rowStride = 9
    let maxAdjacentDelta = 0
    for (let y = 0; y < rowStride; y++) {
      for (let x = 0; x < rowStride - 1; x++) {
        const left = (y * rowStride + x) * 2
        const right = left + 2
        maxAdjacentDelta = Math.max(maxAdjacentDelta, Math.abs(tile.uvs[left] - tile.uvs[right]))
      }
    }

    expect(maxAdjacentDelta).toBeLessThan(0.25)
  })

  it('keeps equirectangular u coordinates continuous through polar tiles', () => {
    const tile = generateTerrainTile({
      bodyId: 'earth',
      face: 'py',
      lod: 4,
      x: 7,
      y: 7,
    }, 100)

    const rowStride = 9
    let maxAdjacentDelta = 0
    for (let y = 0; y < rowStride - 1; y++) {
      for (let x = 0; x < rowStride; x++) {
        const top = (y * rowStride + x) * 2
        const bottom = ((y + 1) * rowStride + x) * 2
        maxAdjacentDelta = Math.max(maxAdjacentDelta, Math.abs(tile.uvs[top] - tile.uvs[bottom]))
      }
    }

    expect(maxAdjacentDelta).toBeLessThan(0.5)
  })
})

describe('mergeTerrainTileData', () => {
  it('merges terrain tile geometry and offsets later tile indices', () => {
    const first = {
      positions: new Float32Array([0, 0, 1, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    }
    const second = {
      positions: new Float32Array([0, 0, -1, -1, 0, 0, 0, -1, 0]),
      normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 2, 1]),
    }

    const merged = mergeTerrainTileData([first, second])

    expect(merged.positions).toBeInstanceOf(Float32Array)
    expect(merged.indices).toBeInstanceOf(Uint32Array)
    expect(Array.from(merged.positions)).toEqual([...first.positions, ...second.positions])
    expect(Array.from(merged.indices)).toEqual([0, 1, 2, 3, 5, 4])
  })
})
