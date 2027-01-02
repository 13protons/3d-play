import { Frustum, Matrix4, MeshBasicMaterial, PerspectiveCamera } from 'three'
import type { InterleavedBufferAttribute, Mesh } from 'three'
import { describe, expect, it } from 'vitest'
import { tileAt } from '../../sim/terrain/cube'
import type { Vec3 } from '../../sim/terrain/cube'
import { TerrainClient } from '../../sim/terrain/client'
import type { TerrainReply, TerrainTile } from '../../sim/terrain/messages'
import { heightAt, TILE_STRIDE } from '../../sim/terrain/tile'
import { DrawnTiles, parentBlend } from '../terrain/drawnTiles'
import { TILE_INDEX, TILE_VERTICES, VERTEX_NUMBERS } from '../terrain/tileMesh'
import type { PackedTile } from '../terrain/tileMesh'

const RADIUS = 1_737_400
const TOP: Vec3 = [0, 0, RADIUS]

/** Tiles about the middle of the pz face, whose meshes arrive when the test says so. */
function view() {
  const waiting = new Map<string, () => void>()
  const tiles = new DrawnTiles({ radius: RADIUS, layer: 1, finestWithin: 0, maxTiles: 100 }, (tile, done) => {
    expect(waiting.has(tile.key)).toBe(false)
    waiting.set(tile.key, () => done({
      origin: TOP, reach: 1000, vertices: new Float32Array(TILE_VERTICES * VERTEX_NUMBERS).fill(Number(tile.key)),
    } satisfies PackedTile))
  })
  tiles.group.material = new MeshBasicMaterial()
  const camera = new PerspectiveCamera(50, 1, 1, 1e8)
  camera.position.set(0, 0, RADIUS + 5000)
  camera.updateMatrixWorld()
  const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
  return {
    tiles,
    waiting,
    arrive() {
      const ready = [...waiting.values()]
      waiting.clear()
      for (const done of ready) done()
    },
    /** The keys of what is drawn, read back from the buffers as the shader does. */
    drawn(toScene = new Matrix4()) {
      tiles.place(toScene, [0, 0, RADIUS + 5000], frustum)
      const places = tiles.relief.places.image.data as Float32Array
      const keys: number[] = []
      for (const mesh of tiles.group.children as Mesh[]) {
        const position = mesh.geometry.getAttribute('position') as InterleavedBufferAttribute
        const slot = mesh.geometry.getAttribute('slot')
        const index = mesh.geometry.index!
        for (let i = 0; i + TILE_INDEX.length <= mesh.geometry.drawRange.count; i += TILE_INDEX.length) {
          const vertex = index.getX(i) - TILE_INDEX[0]
          expect(index.getX(i + TILE_INDEX.length - 1)).toBe(vertex + TILE_INDEX[TILE_INDEX.length - 1])
          const key = position.getX(vertex)
          if (key && slot.getX(vertex) >= 0 && places[slot.getX(vertex) * 8 + 5] && mesh.visible) keys.push(key)
        }
      }
      return keys.sort((a, b) => a - b)
    },
  }
}

const tile = (key: number) => ({
  key: String(key), id: { bodyId: 'moon', face: 'pz', lod: 9, x: 256, y: 256 }, minHeight: 0, maxHeight: 0, heightError: 1, parentError: 2,
  heights: new Float32Array(TILE_STRIDE ** 2),
}) as TerrainTile
const set = (keys: number[], maxErrorRadians = 0.001) => ({ tiles: keys.map(tile), maxErrorRadians })
const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i)

describe('DrawnTiles', () => {
  it('draws nothing until a whole set is here, then keeps it until all of the next is', () => {
    const { tiles, arrive, drawn } = view()
    const show = (keys: number[]) => tiles.show(() => set(keys))
    expect(show([])).toBe(false)
    expect(show(range(1, 40))).toBe(false)
    for (let i = 0; i < 2; i++) {
      expect(show(range(1, 40))).toBe(false)
      expect(drawn()).toEqual([])
      arrive()
    }
    show([])
    arrive()
    // The next set is only looked up when this one is complete.
    expect(show(range(31, 20))).toBe(true)
    expect(drawn()).toEqual(range(1, 40))
    expect(show([])).toBe(true)
    expect(drawn()).toEqual(range(1, 40))
    arrive()
    expect(show(range(31, 20))).toBe(true)
    expect(drawn()).toEqual(range(31, 20))
  })

  it('reuses the room of tiles that are gone', () => {
    const { tiles, arrive, drawn } = view()
    for (let from = 1; from < 3000; from += 100) {
      for (let i = 0; i < 9; i++) {
        tiles.show(() => set(range(from, 100)))
        arrive()
      }
    }
    expect(drawn()).toHaveLength(100)
    // Room for the drawn set and the next one, 53 to a mesh.
    expect(tiles.group.children.length).toBeLessThanOrEqual(4)
  })

  it('tells how far off the drawn ground looks, leaving out what is behind the horizon', () => {
    const { tiles, arrive } = view()
    const eye: Vec3 = [0, 0, RADIUS + 5000]
    expect(tiles.errorRadians(eye)).toBe(Infinity)
    const level = { ...tile(2), heightError: 0, minHeight: -1e4, maxHeight: 1e4 }
    const behind = { ...tile(3), id: { ...tile(3).id, face: 'nz' as const }, heightError: 1e6 }
    const all = () => ({ tiles: [tile(1), level, behind], maxErrorRadians: 0.001 })
    for (let i = 0; i < 2; i++) {
      tiles.show(all)
      arrive()
    }
    tiles.show(all)
    // 1 m, from 5 km up.
    expect(tiles.errorRadians(eye)).toBeCloseTo(1 / 5000, 6)
  })

  it('tells how far off ground is from among it, and from below the radius', () => {
    const errorOf = (one: TerrainTile, height: number) => {
      const { tiles, arrive } = view()
      const all = () => ({ tiles: [one], maxErrorRadians: 0.001 })
      for (let i = 0; i < 2; i++) {
        tiles.show(all)
        arrive()
      }
      tiles.show(all)
      return tiles.errorRadians([0, 0, RADIUS + height])
    }
    const bounds = { minHeight: -100, maxHeight: 100 }
    expect(errorOf({ ...tile(1), ...bounds }, 50)).toBe(1)
    // The finest there is stays as it is.
    expect(errorOf({ ...tile(1), ...bounds, id: { ...tile(1).id, lod: 16, x: 2 ** 15, y: 2 ** 15 } }, 50)).toBe(0)
    expect(errorOf({ ...tile(1), minHeight: -3100, maxHeight: -3000, heights: new Float32Array(TILE_STRIDE ** 2).fill(-3050) }, -2900)).toBeCloseTo(0.01, 6)
  })

  it('leaves out tiles that are not in sight', () => {
    const { tiles, arrive, drawn } = view()
    for (let i = 0; i < 2; i++) {
      tiles.show(() => set([1]))
      arrive()
    }
    tiles.show(() => set([]))
    expect(drawn()).toEqual([1])
    expect(drawn(new Matrix4().makeTranslation(1e6, 0, 0))).toEqual([])
  })

  it('uploads only what changes as tiles come into view and leave it', () => {
    const { tiles, arrive, drawn } = view()
    const spread = () => set(range(1, 6))
    for (let i = 0; i < 2; i++) {
      tiles.show(spread)
      arrive()
    }
    tiles.show(spread)
    expect(drawn()).toEqual(range(1, 6))
    const index = (tiles.group.children[0] as Mesh).geometry.index!
    const uploads = () => {
      const count = index.updateRanges.length
      index.clearUpdateRanges()
      return count
    }
    expect(uploads()).toBe(6)
    const without = (gone: number[]) => () => set(range(1, 6).filter((key) => !gone.includes(key)))
    const show = (ground: () => ReturnType<typeof set>) => {
      tiles.show(ground)
      tiles.show(ground)
      return drawn()
    }
    expect(show(without([2]))).toEqual([1, 3, 4, 5, 6])
    expect(uploads()).toBe(1)
    expect(show(without([1, 2, 3]))).toEqual([4, 5, 6])
    expect(uploads()).toBeLessThanOrEqual(2)
  })

  it('tells the shader how far its ground is stretched, and keeps mountains raised into sight', () => {
    const { tiles, arrive } = view()
    const high = () => ({ tiles: [{ ...tile(1), maxHeight: 9000 }], maxErrorRadians: 0.001 })
    for (let i = 0; i < 2; i++) {
      tiles.show(high)
      arrive()
    }
    tiles.show(high)
    const placed = (aside: number, stretch: number) => {
      const camera = new PerspectiveCamera(50, 1, 1, 1e8)
      camera.position.set(0, 0, RADIUS + 5000)
      camera.updateMatrixWorld()
      tiles.place(new Matrix4().makeTranslation(aside, 0, 0), [0, 0, RADIUS + 5000], new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)), stretch, 0.5)
      const places = [...tiles.relief.places.image.data as Float32Array]
      const at = places.findIndex((value, i) => i % 8 === 5 && value === 1)
      return at < 0 ? null : places.slice(at + 1, at + 3)
    }
    expect(placed(0, 3)).toEqual([0.5, 3])
    // 16 km aside is out of sight, unless its 9 km of height is three times as much.
    expect(placed(16_000, 1)).toBeNull()
    expect(placed(16_000, 3)).toEqual([0.5, 3])
  })

  it('frees its meshes, and ignores what arrives after', () => {
    const { tiles, arrive, drawn, waiting } = view()
    tiles.show(() => set(range(1, 10)))
    tiles.show(() => set(range(1, 10)))
    arrive()
    expect(tiles.show(() => set(range(20, 5)))).toBe(true)
    let disposed = 0
    for (const { geometry } of tiles.group.children as Mesh[]) geometry.addEventListener('dispose', () => disposed++)
    tiles.clear()
    expect(disposed).toBe(1)
    expect(waiting.size).toBe(5)
    arrive()
    expect(tiles.group.children).toEqual([])
    expect(drawn()).toEqual([])
    expect(tiles.show(() => set([]))).toBe(false)
  })

  it('blends a set by the error it was chosen for, until the next set is drawn', () => {
    const { tiles, arrive, drawn } = view()
    const takeover = (key: number) => {
      expect(drawn()).toEqual([key])
      const places = [...tiles.relief.places.image.data as Float32Array]
      return places.find((_, i) => i % 8 === 3 && places[i + 2])
    }
    tiles.show(() => set([1], 0.002))
    tiles.show(() => set([1], 0.002))
    arrive()
    tiles.show(() => set([2], 0.008))
    expect(takeover(1)).toBeCloseTo(2 / 0.002, 3)
    arrive()
    tiles.show(() => set([2], 0.008))
    expect(takeover(2)).toBeCloseTo(2 / 0.008, 3)
  })

  it('keeps its ground when its view is hidden and shown again', () => {
    const { tiles, arrive, drawn } = view()
    let deliver: (reply: TerrainReply) => void = () => {}
    const client = new TerrainClient(() => ({ post() {}, onReply: (handler) => { deliver = handler }, onLost() {}, close() {} }))
    const want = () => client.want({
      id: 'view', bodyId: 'moon', eye: TOP, path: [], maxErrorRadians: 0.001, finestWithin: 0, maxTiles: 100, cullBeyondHorizon: true,
    })
    const show = () => tiles.show(() => ({ tiles: client.drawable('view'), maxErrorRadians: client.maxErrorRadians('view') }))
    const held = { ...tile(1), key: 'moon@v:pz:9:256:256' }
    want()
    deliver({ type: 'tile', tile: held })
    deliver({ type: 'cover', id: 'view', revision: 1, sequence: 1, tiles: [held.key], maxErrorRadians: 0.002 })
    show()
    show()
    arrive()
    expect(show()).toBe(true)
    drawn()
    const before = [...tiles.relief.places.image.data as Float32Array]
    expect(before[3]).toBeCloseTo(2 / 0.002, 3)

    client.cancel('view')
    want()
    for (let frame = 0; frame < 3; frame++) {
      expect(show()).toBe(true)
      drawn()
      expect([...tiles.relief.places.image.data as Float32Array]).toEqual(before)
    }
    client.close()
  })
})

describe('heightUnder', () => {
  const HERE: Vec3 = [0.001, 0.001, 1]
  /** Rises by a metre a column. */
  const ground = (key: number, lod: number, height: number): TerrainTile => ({
    ...tile(key), id: tileAt('moon', HERE, lod), heights: Float32Array.from({ length: TILE_STRIDE ** 2 }, (_, i) => height + (i % TILE_STRIDE)),
  })

  it('goes by the ground that is drawn, not by finer ground still in the making, unless that is higher', () => {
    const { tiles, arrive } = view()
    const show = (...ground: TerrainTile[]) => tiles.show(() => ({ tiles: ground, maxErrorRadians: 0.001 }))
    const coarse = ground(1, 9, 500)
    expect(tiles.heightUnder(HERE)).toBeUndefined()
    show(coarse)
    show()
    arrive()
    show(ground(2, 16, 100))
    expect(tiles.heightUnder(HERE)).toBe(heightAt(coarse, HERE))
    expect(tiles.heightUnder([-1, 0, 0])).toBeUndefined()
    show()
    arrive()
    const higher = ground(3, 16, 900)
    show(higher)
    expect(tiles.heightUnder(HERE)).toBe(heightAt(higher, HERE))
  })
})

describe('parentBlend', () => {
  const err = 0.002

  it('shows its own ground where its children replace it, and the parent\'s where that does', () => {
    for (const heightError of [10, 50, 70, 89]) {
      const tile = { heightError, parentError: 100 }
      const { takeover, factor } = parentBlend(tile, heightError / err, err)
      expect(takeover).toBeCloseTo(100 / err, 6)
      expect(factor).toBeCloseTo(0, 12)
      expect(parentBlend(tile, takeover, err).factor).toBe(1)
      const between = parentBlend(tile, (heightError / err + 0.95 * takeover) / 2, err).factor
      expect(between).toBeCloseTo(0.5, 6)
    }
  })

  it('still becomes its parent when both are as wrong, over the little distance there is', () => {
    const at = (share: number) => parentBlend({ heightError: 100, parentError: 100 }, share * 100 / err, err).factor
    expect(at(0.89)).toBe(0)
    expect(at(0.925)).toBeCloseTo(0.5, 6)
    expect(at(0.96)).toBe(1)
  })

  it('stays finite without error', () => {
    for (const distance of [0, 0.5, 1e6]) {
      const { takeover, factor } = parentBlend({ heightError: 0, parentError: 0 }, distance, err)
      expect(takeover).toBe(1)
      expect(factor).toBeGreaterThanOrEqual(0)
      expect(factor).toBeLessThanOrEqual(1)
    }
  })
})
