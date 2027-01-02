import { BufferAttribute, BufferGeometry, DataTexture, FloatType, Group, InterleavedBuffer, InterleavedBufferAttribute, MathUtils, Matrix4, Mesh, Sphere } from 'three'
import type { Frustum, Material } from 'three'
import { tileAt } from '../../sim/terrain/cube'
import type { Vec3 } from '../../sim/terrain/cube'
import type { TerrainTile } from '../../sim/terrain/messages'
import { distanceToTile, FINEST_LEVEL } from '../../sim/terrain/select'
import { standingAt } from '../../sim/terrain/tile'
import { WaterMotion } from '../water'
import { TILE_INDEX, TILE_LAYOUT, TILE_VERTICES, VERTEX_NUMBERS } from './tileMesh'
import type { PackedTile } from './tileMesh'

/** Tiles that 16-bit indices can reach. */
const PAGE = Math.floor(65536 / TILE_VERTICES)
/** Tiles in the making at a time, which is also the most that can be sent and taken in within a frame. */
const IN_THE_MAKING = 16

const pageIndex = Uint16Array.from({ length: PAGE * TILE_INDEX.length }, (_, i) =>
  Math.floor(i / TILE_INDEX.length) * TILE_VERTICES + TILE_INDEX[i % TILE_INDEX.length])

/** What the shader needs to draw the tiles; see `placeTiles` in BodyMaterial.tsx. */
export interface Relief {
  /** Two texels a slot: its tile's origin in the scene and takeover distance; its blend factor, whether to draw it, how much its slopes come from the body's `reliefTexture`, and how many times their height its points are drawn. */
  places: DataTexture
  /** Body-fixed to scene; only its rotation and scale are used, as its position is too large for 32 bits. */
  turn: Matrix4
  /** Metres around the scene's origin, where the craft is, in which ground never blends; 0 without a craft. */
  finestWithin: number
  water: WaterMotion
}

/** Tiles to draw together, and the error they were chosen for, which is known if there are any. */
interface Ground { tiles: TerrainTile[]; maxErrorRadians?: number }

/** `shown` is the slots that its index draws, in that order. */
interface Page { mesh: Mesh; buffer: InterleavedBuffer; shown: number[] }

interface Built { tile: TerrainTile; slot: number; origin: Vec3; reach: number }

const scratch = new Sphere()

/**
 * The ground of one body in one view. Tiles share a few meshes, "pages", as a mesh for each would cost the
 * renderer more than all other work on terrain: every tile has a slot in a page's buffer, and `places`
 * says where that slot is drawn, if at all.
 */
export class DrawnTiles {
  /** Not turned with the body: `places` holds each tile's position, worked out in 64 bits. */
  readonly group = new Group() as Group & { material?: Material }
  readonly relief: Relief
  private readonly radius: number
  private readonly layer: number
  /** Room for the drawn tiles and the next ones. */
  private readonly slots: number
  private readonly build: (tile: TerrainTile, done: (packed: PackedTile | null) => void) => void
  private readonly pages: Page[] = []
  /** Taken from the end, so that few pages are used. */
  private free: number[]
  private readonly built = new Map<string, Built>()
  private readonly making = new Set<string>()
  private goal: Ground = { tiles: [] }
  private drawn: Built[] = []
  private drawnError = 1

  constructor(
    { radius, layer, finestWithin, maxTiles }: { radius: number; layer: number; finestWithin: number; maxTiles: number },
    /** Gives null if it will not build the tile after all. */
    build: (tile: TerrainTile, done: (packed: PackedTile | null) => void) => void,
  ) {
    this.radius = radius
    this.layer = layer
    this.slots = 2 * maxTiles
    this.free = this.allSlots()
    this.build = build
    this.relief = {
      places: new DataTexture(new Float32Array(this.slots * 8), 2, this.slots, undefined, FloatType),
      turn: new Matrix4(),
      finestWithin,
      water: new WaterMotion(),
    }
  }

  /**
   * Works towards what `latest` gives, and draws it once all of it is here; until then the last such set
   * stays, so there is never a hole or an overlap. Returns whether there is anything to draw.
   */
  show(latest: () => Ground): boolean {
    if (this.goal.tiles.every(({ key }) => this.built.has(key))) {
      if (this.goal.tiles.length) {
        this.drawn = this.goal.tiles.map(({ key }) => this.built.get(key)!)
        this.drawnError = this.goal.maxErrorRadians!
      }
      const before = this.goal.tiles
      this.goal = latest()
      // Mostly nothing changes from one frame to the next.
      if (before.length && before.length === this.goal.tiles.length && before.every(({ key }, i) => key === this.goal.tiles[i].key)) return true
      const used = new Set([...this.goal.tiles, ...this.drawn.map(({ tile }) => tile)].map(({ key }) => key))
      for (const [key, { slot }] of this.built) {
        if (used.has(key)) continue
        this.built.delete(key)
        this.free.push(slot)
      }
    }
    for (const tile of this.goal.tiles) {
      if (this.making.size === IN_THE_MAKING) break
      if (this.built.has(tile.key) || this.making.has(tile.key)) continue
      this.making.add(tile.key)
      this.build(tile, (packed) => {
        this.making.delete(tile.key)
        if (packed && this.goal.tiles.includes(tile)) this.keep(tile, packed)
      })
    }
    return this.drawn.length > 0
  }

  /**
   * Height of the drawn ground in a body-fixed direction, or of the ground about to be drawn if that is higher.
   * It is for something close to it, where no tile is blended into its parent.
   */
  heightUnder(direction: Vec3): number | undefined {
    let highest: number | undefined
    // The tile there would be at each level of detail, as working it out for every drawn tile takes longer than all the rest.
    const under: Array<TerrainTile['id']> = []
    const look = (tile: TerrainTile) => {
      const { face, x, y } = under[tile.id.lod] ??= tileAt(tile.id.bodyId, direction, tile.id.lod)
      if (face !== tile.id.face || x !== tile.id.x || y !== tile.id.y) return
      highest = Math.max(highest ?? -Infinity, standingAt(tile, direction, this.radius))
    }
    for (const { tile } of this.drawn) look(tile)
    for (const tile of this.goal.tiles) look(tile)
    return highest
  }

  /** The most that any drawn tile within sight that can still get finer is off, as an angle seen from `eye`; endless while there are none drawn. */
  errorRadians(eye: Vec3): number {
    if (!this.drawn.length) return Infinity
    // Ground can lie below the radius, and the eye with it.
    const base = Math.min(0, this.heightUnder(eye) ?? 0)
    /** How far off the horizon is from a height; ground farther than that from both sides is behind it. */
    const horizon = (height: number) => Math.sqrt(2 * this.radius * Math.max(0, height - base))
    const sight = horizon(Math.hypot(...eye) - this.radius)
    return this.drawn.reduce((most, { tile }) => {
      if (tile.id.lod === FINEST_LEVEL) return most
      // As tiles are selected: under a metre away, or within the tile's bounds, counts as a metre.
      const distance = Math.max(1, distanceToTile(eye, tile.id, this.radius, tile))
      return distance < sight + horizon(tile.maxHeight) ? Math.max(most, tile.heightError / distance) : most
    }, 0)
  }

  /** Sets the drawn tiles where they are this frame. `eye` is body-fixed; the frustum and `toScene` are the scene's. */
  place(toScene: Matrix4, eye: Vec3, frustum: Frustum, stretch = 1, pictured = 0): void {
    const { places, turn } = this.relief
    turn.copy(toScene)
    const scale = toScene.getMaxScaleOnAxis()
    const values = places.image.data as Float32Array
    values.fill(0)
    for (const { mesh, buffer } of this.pages) {
      // The renderer uploads new tiles only when it draws the page; left for later they add up to a stutter.
      mesh.visible = buffer.updateRanges.length > 0
      mesh.material = this.group.material!
    }
    const inView: number[][] = this.pages.map(() => [])
    for (const { tile, slot, origin, reach } of this.drawn) {
      scratch.center.set(...origin).applyMatrix4(toScene)
      // Blending moves the ground by less than the parent's error.
      scratch.radius = (reach + tile.parentError + Math.max(-tile.minHeight, tile.maxHeight) * (stretch - 1)) * scale
      if (!frustum.intersectsSphere(scratch)) continue
      const { takeover, factor } = parentBlend(tile, distanceToTile(eye, tile.id, this.radius, tile), this.drawnError)
      const { x, y, z } = scratch.center
      values.set([x, y, z, takeover, factor, 1, pictured, stretch], slot * 8)
      inView[Math.floor(slot / PAGE)].push(slot % PAGE)
    }
    this.pages.forEach((page, i) => showSlots(page, inView[i]))
    places.needsUpdate = true
  }

  clear(): void {
    this.goal = { tiles: [] }
    this.drawn = []
    // It runs every frame for each distant body.
    if (!this.built.size) return
    this.free = this.allSlots()
    this.built.clear()
    for (const { mesh } of this.pages) {
      this.group.remove(mesh)
      mesh.geometry.dispose()
    }
    this.pages.length = 0
  }

  dispose(): void {
    this.clear()
    this.relief.places.dispose()
  }

  private allSlots(): number[] {
    return Array.from({ length: this.slots }, (_, i) => this.slots - 1 - i)
  }

  private keep(tile: TerrainTile, { origin, reach, vertices }: PackedTile): void {
    const slot = this.free.pop()!
    this.built.set(tile.key, { tile, slot, origin, reach })
    while (this.pages.length <= slot / PAGE) this.addPage()
    const { buffer } = this.pages[Math.floor(slot / PAGE)]
    const start = (slot % PAGE) * vertices.length
    for (let i = SLOT_OFFSET; i < vertices.length; i += VERTEX_NUMBERS) vertices[i] = slot
    buffer.set(vertices, start)
    buffer.addUpdateRange(start, vertices.length)
    buffer.needsUpdate = true
  }

  private addPage(): void {
    const buffer = new InterleavedBuffer(new Float32Array(PAGE * TILE_VERTICES * VERTEX_NUMBERS), VERTEX_NUMBERS)
    const geometry = new BufferGeometry()
    let offset = 0
    for (const [name, size] of Object.entries(TILE_LAYOUT)) {
      geometry.setAttribute(name, new InterleavedBufferAttribute(buffer, size, offset))
      offset += size
    }
    geometry.setIndex(new BufferAttribute(new Uint16Array(pageIndex.length), 1))
    // The renderer sorts by its middle, which it would work out from all the vertices.
    geometry.boundingSphere = new Sphere()
    const mesh = new Mesh(geometry, this.group.material)
    mesh.frustumCulled = false
    mesh.layers.set(this.layer)
    this.group.add(mesh)
    this.pages.push({ mesh, buffer, shown: [] })
  }
}

/**
 * Has a page draw only these slots: the graphics card would work through the vertices of all others to show nothing.
 * Those it draws already stay where they are in the index, so that little is uploaded while the camera turns.
 */
function showSlots(page: Page, slots: number[]): void {
  const { shown, mesh: { geometry } } = page
  const index = geometry.index!
  const size = TILE_INDEX.length
  if (slots.length) page.mesh.visible = true
  // Never nothing, which browsers warn about: a triangle out of view costs as little.
  geometry.setDrawRange(0, Math.max(3, slots.length * size))
  const wanted = new Set(slots)
  const drawn = new Set(shown)
  const toPlace = [...slots.filter((slot) => !drawn.has(slot)), ...shown.slice(slots.length).filter((slot) => wanted.has(slot))]
  shown.length = Math.min(shown.length, slots.length)
  for (let i = 0; i < slots.length; i++) {
    if (wanted.has(shown[i])) continue
    const slot = shown[i] = toPlace.pop()!
    ;(index.array as Uint16Array).set(pageIndex.subarray(slot * size, (slot + 1) * size), i * size)
    index.addUpdateRange(i * size, size)
    index.needsUpdate = true
  }
}

const SLOT_OFFSET = TILE_LAYOUT.position + TILE_LAYOUT.parentDrop + TILE_LAYOUT.up

/**
 * How a tile whose nearest ground is `distance` away blends into its parent: the distance where the
 * parent takes its place, and how much of the blend it may show, from 0 to 1.
 *
 * Its own children start from its own ground, so it must show that, even at its far side, where they
 * replace it. Known limit: a tile split sooner than its error asks, for the path, or whose
 * `heightError` is near its `parentError`, can still step; and as the factor is the whole tile's,
 * neighbours can differ slightly in light along their edge.
 */
export function parentBlend(
  { heightError, parentError }: Pick<TerrainTile, 'heightError' | 'parentError'>,
  distance: number,
  maxErrorRadians: number,
): { takeover: number; factor: number } {
  // A tile without error has nothing to blend, but smoothstep still needs two different edges.
  const takeover = Math.max(1, parentError / maxErrorRadians)
  // Kept below 0.95, so that the tile always becomes its parent before that takes over.
  const split = Math.min(0.9, heightError / parentError || 0)
  return { takeover, factor: MathUtils.smoothstep(distance / takeover, split, 0.95) }
}
