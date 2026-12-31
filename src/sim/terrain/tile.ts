import { CRATER_DEPTH } from './craters'
import { directionToFace, gridToDirection, tileEdgeMeters, tileKey } from './cube'
import type { TileId, Vec3 } from './cube'
import type { Ground } from './ground'
import type { TerrainTile } from './messages'
import { FINEST_LEVEL } from './select'

export const TILE_SEGMENTS = 32
/** Points in a row: one more than the segments, and a border point at each end. */
export const TILE_STRIDE = 35

// How far a shore may lie from its place, for each metre of ground height off by as much. The step
// from sea to land shows from afar, though the ground there is nearly level.
const SHORE_ERROR = 1 / 6

/** Metres between a tile's points, at most. */
export function pointSpacing(radius: number, lod: number): number {
  return tileEdgeMeters(radius, lod) / TILE_SEGMENTS
}

/** Direction of a tile's point; column and row run from 0 to 32, and the border is the neighbours' next points. */
export function tilePoint({ face, lod, x, y }: TileId, column: number, row: number): Vec3 {
  // Whole numbers until the division, so neighbours get the very same direction on a shared edge.
  const half = 2 ** lod * TILE_SEGMENTS / 2
  return gridToDirection(face, (x * TILE_SEGMENTS + column) / half - 1, (y * TILE_SEGMENTS + row) / half - 1)
}

/** Height on the drawn triangles; column and row as for `tilePoint`, from -1 to 33. */
export function gridHeight(heights: Float32Array, column: number, row: number): number {
  const left = Math.min(TILE_SEGMENTS, Math.floor(column))
  const top = Math.min(TILE_SEGMENTS, Math.floor(row))
  const s = column - left
  const t = row - top
  const start = (top + 1) * TILE_STRIDE + left + 1
  const b = heights[start + 1]
  const c = heights[start + TILE_STRIDE]
  // Each cell is drawn as two triangles: corners a, c, b, then b, c, d.
  if (s + t <= 1) {
    const a = heights[start]
    return a + s * (b - a) + t * (c - a)
  }
  const d = heights[start + TILE_STRIDE + 1]
  return d + (1 - s) * (c - d) + (1 - t) * (b - d)
}

/** Height of the ground in a direction that the tile covers. */
export function heightAt({ id, heights }: Pick<TerrainTile, 'id' | 'heights'>, direction: Vec3): number {
  const { u, v } = directionToFace(direction)
  const across = (value: number, index: number) => ((value + 1) / 2 * 2 ** id.lod - index) * TILE_SEGMENTS
  return gridHeight(heights, across(u, id.x), across(v, id.y))
}

/** The tile's map chunks must be prepared. Only level 0 has no parent. */
export function buildTile(ground: Ground, id: TileId, parent: TerrainTile | null): TerrainTile {
  const spacing = pointSpacing(ground.radius, id.lod)
  const heights = new Float32Array(TILE_STRIDE ** 2)
  const beds = ground.wet && new Float32Array(TILE_STRIDE ** 2)
  const parentHeights = new Float32Array(TILE_STRIDE ** 2)
  // Only the finest, which craft touch: a coarser one would pass it on to its children as ground.
  const built = id.lod === FINEST_LEVEL ? ground.built : undefined
  let change = 0
  for (let i = 0; i < heights.length; i++) {
    const column = (i % TILE_STRIDE) - 1
    const row = Math.floor(i / TILE_STRIDE) - 1
    if (beds) {
      const { surface, above } = ground.wet!(tilePoint(id, column, row), 2 * spacing)
      heights[i] = surface
      beds[i] = above
    } else heights[i] = ground.height(tilePoint(id, column, row), 2 * spacing)
    parentHeights[i] = parent
      ? gridHeight(parent.heights, ((id.x % 2) * TILE_SEGMENTS + column) / 2, ((id.y % 2) * TILE_SEGMENTS + row) / 2)
      : heights[i]
    change = Math.max(change, Math.abs(heights[i] - parentHeights[i]))
  }
  // How far the sphere rises over the middle of a cell's diagonal.
  const curve = spacing ** 2 / (4 * ground.radius)
  // Half the deepest crater still to come, which the change from the parent says nothing about.
  const shore = beds?.some((bed) => bed <= 0) && beds.some((bed) => bed > 0) ? SHORE_ERROR * spacing : 0
  const hidden = Math.max(CRATER_DEPTH / 2 * ground.largestOmitted(2 * spacing), (ground.hidden?.(id, 2 * spacing) ?? 0) / 4, shore)
  // The parent's caps it, so a tile blends out just where selection merges it; `hidden` only shrinks, so still fits.
  const heightError = parent
    ? Math.min(parent.heightError, Math.max(change / 2 + curve, hidden))
    : ground.detailBound(2 * spacing) + curve
  const { min, max } = ground.range(id)
  const tops = built && Array.from(heights, (_, i) => built(tilePoint(id, (i % TILE_STRIDE) - 1, Math.floor(i / TILE_STRIDE) - 1)))
  const bare = tops?.some((top) => top > -Infinity) ? heights.slice() : undefined
  if (bare) tops!.forEach((top, i) => { heights[i] = Math.max(heights[i], top) })
  return {
    key: tileKey(id, ground.version),
    id,
    heights,
    beds,
    bare,
    parentHeights,
    materials: new Uint8Array(TILE_STRIDE ** 2),
    // Rounded as the heights are. A flat triangle also dips below its corners, by less than the
    // curve drops over one spacing, as no point of it is that far from them all.
    minHeight: Math.fround(min) - spacing ** 2 / (2 * ground.radius),
    maxHeight: Math.fround(max),
    heightError,
    parentError: parent ? parent.heightError : heightError,
  }
}
