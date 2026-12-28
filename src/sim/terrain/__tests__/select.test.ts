/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it } from 'vitest'
import manifest from '../../../../public/data/bodies/moon/manifest.json'
import { CUBE_FACES, faceToDirection, tileAt, tileEdgeMeters, tileKey, tileParent } from '../cube'
import type { TileId, Vec3 } from '../cube'
import { openGround } from '../ground'
import type { Ground } from '../ground'
import type { TerrainInterest, TerrainTile } from '../messages'
import { distanceToTile, selectTiles } from '../select'
import type { HeldTile } from '../select'
import { buildTile, pointSpacing } from '../tile'

const RADIUS = manifest.physics.radius
const BODY = { radius: RADIUS, lowest: -3000, highest: 3000 }
/** One pixel of a 60° view 1546 px tall. */
const PIXEL = (2 * Math.tan(Math.PI / 6)) / 1546
const key = (id: TileId) => tileKey(id, '')

/** Deterministic noise, so failures repeat. */
const noise = (n: number) => {
  const value = Math.sin(n * 12.9898) * 43758.5453
  return value - Math.floor(value)
}
const direction = (n: number): Vec3 => faceToDirection(CUBE_FACES[n % 6], noise(n) * 2 - 1, noise(n + 0.5) * 2 - 1)
/** The point this high over the reference sphere; the direction may have any length. */
const above = (toward: Vec3, height: number) => toward.map((value) => (value * (RADIUS + height)) / Math.hypot(...toward)) as Vec3
const cosine = (a: Vec3, b: Vec3) => (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b))

/** Every tile is held; errors halve with each level, as on the Moon. */
const everywhere = ({ lod }: TileId): HeldTile => ({ heightError: 1500 / 2 ** (lod - 2), minHeight: -3000 / 2 ** (lod - 2), maxHeight: 3000 / 2 ** (lod - 2) })

const view = (eye: Vec3, changes: Partial<TerrainInterest> = {}): TerrainInterest => ({
  id: 'view', revision: 1, bodyId: 'moon', eye, path: [], maxErrorRadians: 1.5 * PIXEL, finestWithin: 150, maxTiles: 400, cullBeyondHorizon: true, ...changes,
})
const contact = (eye: Vec3, path: TerrainInterest['path']) => view(eye, { path, maxErrorRadians: 0.1, finestWithin: 20, maxTiles: 200, cullBeyondHorizon: false })

/** How many tiles of the cover hold a direction. */
const holding = (cover: TileId[], at: Vec3) => cover.filter((id) => key(tileAt('moon', at, id.lod)) === key(id)).length
const levelAt = (cover: TileId[], at: Vec3) => cover.find((id) => key(tileAt('moon', at, id.lod)) === key(id))?.lod

describe('distance to a tile', () => {
  it('is never more than the distance to any ground in it, and nearly reached', () => {
    for (let n = 0; n < 400; n++) {
      const lod = n % 17
      const id = tileAt('moon', direction(n), lod)
      const range = { minHeight: -2000 / (lod + 1), maxHeight: 1500 / (lod + 1) }
      const edge = tileEdgeMeters(RADIUS, lod)
      const near = direction(n).map((value, i) => value + (noise(n + i / 7) - 0.5) * 4 * edge / RADIUS) as Vec3
      // From all round the tile, from the far side of the body, and from inside the globe.
      const eye = n % 10 === 0 ? above(direction(n + 1), 1e5) : near.map((value) => value * (RADIUS + (noise(n + 0.9) - 0.4) * 2 * edge)) as Vec3
      const found = distanceToTile(eye, id, RADIUS, range)
      let least = Infinity
      const steps = 12
      for (let i = 0; i <= steps; i++) {
        for (let j = 0; j <= steps; j++) {
          const at = faceToDirection(id.face, ((id.x + i / steps) / 2 ** lod) * 2 - 1, ((id.y + j / steps) / 2 ** lod) * 2 - 1)
          for (let k = 0; k <= steps; k++) {
            const point = above(at, range.minHeight + ((range.maxHeight - range.minHeight) * k) / steps)
            least = Math.min(least, Math.hypot(point[0] - eye[0], point[1] - eye[1], point[2] - eye[2]))
          }
        }
      }
      expect(found).toBeLessThanOrEqual(least + 1e-6)
      expect(least - found).toBeLessThan(edge / steps + 3500 / (lod + 1) / steps)
    }
  })

  it('is 0 inside the volume', () => {
    const id = tileAt('moon', direction(3), 16)
    const middle = faceToDirection(id.face, ((id.x + 0.5) / 2 ** 16) * 2 - 1, ((id.y + 0.5) / 2 ** 16) * 2 - 1)
    expect(distanceToTile(above(middle, -5), id, RADIUS, { minHeight: -10, maxHeight: 0 })).toBeCloseTo(0, 6)
    expect(distanceToTile(above(middle, 1000), id, RADIUS, { minHeight: -10, maxHeight: 0 })).toBeCloseTo(1000, 6)
  })
})

describe('tile selection', () => {
  it('covers every direction the eye can see exactly once', () => {
    for (const height of [-2500, 0, 2, 1000, 100_000, 5_000_000]) {
      const eye = above(direction(7), height)
      const { cover } = selectTiles(view(eye), BODY, everywhere)
      // The farthest highest ground that clears the lowest globe.
      const globe = RADIUS + BODY.lowest
      const horizon = Math.acos(Math.min(1, globe / Math.hypot(...eye))) + Math.acos(globe / (RADIUS + BODY.highest))
      let seen = 0
      for (let n = 0; n < 1000; n++) {
        const at = direction(n)
        // Half of them close by, where the small tiles are.
        const spot = n % 2 ? at : direction(7).map((value, i) => value + at[i] * 0.05 * noise(n)) as Vec3
        const visible = cosine(spot, eye) > Math.cos(horizon)
        if (visible) seen++
        const count = holding(cover, spot)
        if (visible) expect(count).toBe(1)
        else expect(count).toBeLessThanOrEqual(1)
      }
      expect(seen).toBeGreaterThan(300)
    }
  })

  it('covers the whole body when the horizon does not count', () => {
    const { cover } = selectTiles(contact(above(direction(7), 1000), []), BODY, everywhere)
    for (let n = 0; n < 1000; n++) expect(holding(cover, direction(n))).toBe(1)
  })

  it('reaches level 16 all along an impact path, not only at its sampled points', () => {
    const down = direction(11)
    const side = direction(12)
    // Slanted, two points 28 km apart: it is near the ground only between them.
    const at = (t: number) => above(down, 0).map((value, i) => value + down[i] * (0.5 - t) * 20_000 + (side[i] - down[i] * cosine(side, down)) * (t - 0.5) * 20_000) as Vec3
    const flat = ({ lod }: TileId): HeldTile => ({ ...everywhere({ lod } as TileId), minHeight: 0, maxHeight: 0 })
    const { cover } = selectTiles(contact(at(0), [{ position: at(1), secondsAhead: 10 }]), BODY, flat)
    expect(levelAt(cover, at(0.5))).toBe(16)
    // 30 m along the path is within 20 m of the ground too.
    expect(levelAt(cover, at(0.5 + 15 / 20_000))).toBe(16)
    expect(levelAt(cover, at(0))).toBeLessThan(16)
    expect(levelAt(cover, at(1))).toBeLessThan(16)
  })

  it('stays coarse on a fast flyby at 50 km', () => {
    const [a, b] = [direction(11), direction(12)]
    const eye = above(a, 50_000)
    const path = Array.from({ length: 64 }, (_, i) => {
      return { position: above(a.map((value, k) => value + b[k] * 0.0005 * i) as Vec3, 50_000), secondsAhead: i / 3 }
    })
    const { cover } = selectTiles(contact(eye, path), BODY, everywhere)
    expect(Math.max(...cover.map((id) => id.lod))).toBeLessThan(8)
  })

  it('leaves a 42 m tile whole for a craft 1 km away', () => {
    const { cover } = selectTiles(contact(above(direction(11), 1000), []), BODY, (id) => ({ ...everywhere(id), minHeight: -10, maxHeight: 0 }))
    expect(Math.max(...cover.map((id) => id.lod))).toBeLessThan(16)
  })

  it('keeps a complete cover when over budget, and never passes it', () => {
    const eye = above(direction(7), 1000)
    for (const maxTiles of [96, 97, 150, 400, 700]) {
      const { cover, maxErrorRadians } = selectTiles(view(eye, { maxTiles, cullBeyondHorizon: false }), BODY, everywhere)
      expect(cover.length).toBeLessThanOrEqual(maxTiles)
      expect(cover.length).toBeGreaterThan(maxTiles - 3)
      for (let n = 0; n < 500; n++) expect(holding(cover, direction(n))).toBe(1)
      // What the reached error promises, for all but the finest tiles.
      const worst = Math.max(...cover.filter((id) => id.lod < 16).map((id) => {
        const tile = everywhere(id)
        return tile.heightError / Math.max(1, distanceToTile(eye, id, RADIUS, tile))
      }))
      expect(maxErrorRadians).toBe(worst)
    }
  })

  it('gives back the error asked for when the budget is enough', () => {
    const interest = view(above(direction(7), 100_000), { maxErrorRadians: 0.01 })
    const { cover, maxErrorRadians } = selectTiles(interest, BODY, everywhere)
    expect(cover.length).toBeLessThan(400)
    expect(maxErrorRadians).toBe(0.01)
  })

  it('drops the finest ground last, and what is needed latest first', () => {
    // Too long a run at ground level for the budget, and it ends under the eye, where errors look largest.
    const along = (i: number) => direction(11).map((value, k) => value + (direction(12)[k] - value) * i * 1e-4) as Vec3
    const path = Array.from({ length: 30 }, (_, i) => ({ position: above(along(i), 0), secondsAhead: i + 1 }))
    const { cover } = selectTiles(contact(above(along(29), 20_000), path), BODY, everywhere)
    expect(cover.length).toBeLessThanOrEqual(200)
    expect(levelAt(cover, along(0))).toBe(16)
    expect(levelAt(cover, along(29))).toBeLessThan(16)
  })

  it('keeps a 5 km mountain that stands past the horizon', () => {
    const top = direction(9)
    const side = direction(10)
    const away = side.map((value, i) => value - top[i] * cosine(side, top)) as Vec3
    const from = (distance: number) => top.map((value, i) => value * Math.cos(distance / RADIUS) + (away[i] / Math.hypot(...away)) * Math.sin(distance / RADIUS)) as Vec3
    // From 100 m up the bare horizon is 19 km off, and a 5 km top shows from 150 km.
    const eye = above(top, 100)
    const fine = () => ({ heightError: 1000, minHeight: 0, maxHeight: 0 })
    const cover = (highest: number) => selectTiles(view(eye, { maxErrorRadians: 0.0062, maxTiles: 4000 }), { radius: RADIUS, lowest: 0, highest }, (id) => id.lod < 8 ? fine() : { ...fine(), heightError: 0 }).cover
    expect(holding(cover(5000), from(140_000))).toBe(1)
    expect(holding(cover(0), from(140_000))).toBe(0)
    expect(holding(cover(5000), from(300_000))).toBe(0)
  })

  it('asks for the coarsest tiles, then what the path needs soonest, coarse to fine, then the largest errors', () => {
    const start = selectTiles(view(above(direction(7), 1000)), BODY, () => undefined)
    expect(start.missing).toHaveLength(start.cover.length)
    expect(start.cover.every((id) => id.lod === 2)).toBe(true)
    expect(key(start.missing[0])).toBe(key(tileAt('moon', direction(7), 2)))

    const [a, b] = [direction(11), direction(12)]
    const near = (t: number) => a.map((value, i) => value + (b[i] - value) * t) as Vec3
    const path = [0, 0.01, 0.02].map((t, i) => ({ position: above(near(t), 0), secondsAhead: 5 * (i + 1) }))
    // The path ends under the eye, so what is needed last is nearest. One coarse tile far from it all is missing too.
    const far = key(tileAt('moon', near(-1), 2))
    const interest = contact(above(near(0.02), 20_000), path)
    // Next to no relief makes a root's own error the smallest of all, so only its level can put it first.
    const smooth = { radius: RADIUS, lowest: -1, highest: 1 }
    const { missing } = selectTiles({ ...interest, maxTiles: 400 }, smooth, (id) => id.lod < 8 && key(id) !== far ? everywhere(id) : undefined)
    const place = (at: Vec3, lod: number) => missing.findIndex((id) => key(id) === key(tileAt('moon', at, lod)))
    expect(place(near(-1), 2)).toBe(0)
    expect(place(near(0), 8)).toBeGreaterThan(0)
    expect(place(near(0.01), 8)).toBeGreaterThan(place(near(0), 8))
    expect(place(near(0.02), 8)).toBeGreaterThan(place(near(0.01), 8))
    // Off the path: children of the parents with the largest error.
    const rest = missing.slice(place(near(0.02), 8) + 1).map((id) => {
      const parent = tileParent(id)!
      return everywhere(parent).heightError / Math.max(1, distanceToTile(interest.eye, parent, RADIUS, everywhere(parent)))
    })
    expect(new Set(rest).size).toBeGreaterThan(1)
    expect(rest).toEqual([...rest].sort((x, y) => y - x))

    // On the ground at a cube corner three faces are needed at once; the one held least comes first.
    // Every other tile is one beside the path.
    const corner = faceToDirection('px', 1, 1)
    const touching = selectTiles({ ...contact(above(corner, 0), []), maxTiles: 400 }, smooth, (id) => id.lod < (tileAt('moon', corner, 0).face === id.face ? 6 : 4) ? everywhere(id) : undefined)
    const levels = [0, 2, 4].map((i) => touching.missing[i].lod)
    expect(levels).toEqual([4, 4, 6])
  })

  it('sharpens the ground beside a low, fast path that needs more tiles than can be built', () => {
    // 1.7 km/s at 100 m, starting with nothing: five interests and 285 tiles a second, for 5 s.
    const [start, side] = [direction(7), direction(8)]
    const away = side.map((value, i) => value - start[i] * cosine(side, start)) as Vec3
    const at = (seconds: number) => above(start.map((value, i) => value + (away[i] / Math.hypot(...away)) * Math.tan((1700 * seconds) / RADIUS)) as Vec3, 100)
    const built = new Set<string>()
    const held = (id: TileId) => built.has(key(id)) ? everywhere(id) : undefined
    let interest = view(at(0))
    for (let now = 0; now < 5; now += 0.2) {
      interest = view(at(now), { path: Array.from({ length: 64 }, (_, i) => ({ position: at(now + (i * 20) / 63), secondsAhead: (i * 20) / 63 })) })
      // Two for each selection: always taking the first alone would build nothing but the path.
      for (let n = 0; n < 57; n += 2) for (const id of selectTiles(interest, BODY, held).missing.slice(0, 2)) built.add(key(id))
    }
    let worst = 0
    for (const id of selectTiles(interest, BODY, held).cover) {
      if (interest.path.some(({ position }) => distanceToTile(position, id, RADIUS, everywhere(id)) < 300)) continue
      let drawn: TileId | null = id
      while (drawn && !built.has(key(drawn))) drawn = tileParent(drawn)
      worst = Math.max(worst, everywhere(drawn!).heightError / distanceToTile(interest.eye, id, RADIUS, everywhere(id)))
    }
    expect(worst).toBeGreaterThan(0)
    expect(worst).toBeLessThan(25 * PIXEL)
  })

  it('settles on the tiles it would choose with every tile held', () => {
    const down = direction(7)
    const path = [{ position: above(down, 0), secondsAhead: 5 }]
    for (const interest of [view(above(down, 1000)), view(above(down, 100_000)), contact(above(down, 5000), path)]) {
      // All that is missing at once, or one tile at a time as the server does.
      for (const batch of [Infinity, 1]) {
        const built = new Set<string>()
        let selection = selectTiles(interest, BODY, () => undefined)
        let rounds = 0
        while (selection.missing.length) {
          rounds++
          for (const id of selection.missing.slice(0, batch)) built.add(key(id))
          selection = selectTiles(interest, BODY, (id) => built.has(key(id)) ? everywhere(id) : undefined)
        }
        expect(selection).toEqual(selectTiles(interest, BODY, everywhere))
        // One for each level from 2 to 16.
        if (batch > 1) expect(rounds).toBeLessThanOrEqual(15)
      }
    }
  })

  it('answers the same for the same input', () => {
    // Straight over a cube corner, where many tiles tie.
    const interest = view(above(faceToDirection('px', 1, 1), 1000))
    expect(selectTiles(interest, BODY, everywhere)).toEqual(selectTiles(structuredClone(interest), BODY, everywhere))
  })

  it('changes the reached error only a little as the eye moves', () => {
    for (const height of [200, 1000, 10_000, 100_000]) {
      let before = 0
      for (let step = 0; step < 100; step++) {
        // 1% of the height at a time, sideways and down.
        const at = direction(7).map((value, i) => value + direction(8)[i] * step * 0.01 * height / RADIUS) as Vec3
        const { maxErrorRadians } = selectTiles(view(above(at, height * 0.995 ** step)), BODY, everywhere)
        if (step) expect(Math.abs(Math.log(maxErrorRadians / before))).toBeLessThan(Math.log(1.1))
        before = maxErrorRadians
      }
    }
  })
})

describe('tile selection on the real Moon', () => {
  let ground: Ground
  const tiles = new Map<string, TerrainTile>()
  async function build(id: TileId): Promise<TerrainTile> {
    let tile = tiles.get(key(id))
    if (!tile) {
      const above = tileParent(id)
      const parent = above && await build(above)
      await ground.prepare(id, 2 * pointSpacing(RADIUS, id.lod))
      tile = buildTile(ground, id, parent)
      tiles.set(key(id), tile)
    }
    return tile
  }
  /** Selects and builds until nothing is missing, starting with no tiles. */
  async function settle(interest: TerrainInterest, batch = Infinity) {
    const held = new Map<string, TerrainTile>()
    for (;;) {
      const { cover, missing, maxErrorRadians } = selectTiles(interest, ground, (id) => held.get(key(id)))
      if (!missing.length) return { cover, maxErrorRadians, order: [...held.values()].map(({ id }) => id) }
      for (const id of missing.slice(0, batch)) held.set(key(id), await build(id))
    }
  }
  beforeAll(async () => {
    ground = await openGround('moon', manifest, async (path) => new Uint8Array(await readFile(`public${path}`)).buffer)
  })

  it('uses fewer tiles on a plain than on a crater rim at the same distance', async () => {
    const at = (latitude: number, longitude: number): Vec3 => {
      const [lat, lon] = [latitude, longitude].map((degrees) => (degrees * Math.PI) / 180)
      return [Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon)]
    }
    const count = async (place: Vec3) => {
      const eye = above(place, 20_000)
      return (await settle(view(eye, { maxErrorRadians: 0.01, maxTiles: 2000 }))).cover.length
    }
    // The middle of the Sea of Serenity, and Tycho's rim.
    expect(await count(at(28, 17))).toBeLessThan(await count(at(-43.3, -9.8)))
  }, 60_000)

  it('builds the finest ground under the craft and at an impact point first, one tile at a time', async () => {
    const down = direction(7)
    const finest = tileAt('moon', down, 16)
    const { minHeight, maxHeight } = await build(finest)
    const eye = above(down, maxHeight + 1000)
    const landing = [{ position: above(down, minHeight), secondsAhead: 5 }]
    const dive = [{ position: above(down, minHeight), secondsAhead: 20 }]
    for (const [interest, most] of [[view(eye, { path: landing }), 60], [contact(above(down, maxHeight + 50_000), dive), 130]] as const) {
      const { cover, order } = await settle(interest, 1)
      expect(levelAt(cover, down)).toBe(16)
      expect(cover.length).toBeLessThanOrEqual(interest.maxTiles)
      expect(order.findIndex((id) => key(id) === key(finest)) + 1).toBeLessThanOrEqual(most)
      // Nothing is built that the budget drops later: only the cover and its ancestors.
      const needed = new Set<string>()
      for (const id of cover) for (let at: TileId | null = id; at && at.lod >= 2; at = tileParent(at)) needed.add(key(at))
      expect(new Set(order.map(key))).toEqual(needed)
    }
  }, 60_000)
  it('keeps the whole view sharp on a low, fast pass, and the ground under the craft finest', async () => {
    // 1.7 km/s for 20 s, always 100 m over the ground: far more of the finest ground than the budget holds.
    const [start, side] = [direction(7), direction(8)]
    const away = side.map((value, i) => value - start[i] * cosine(side, start)) as Vec3
    const path: TerrainInterest['path'] = []
    for (let i = 0; i < 64; i++) {
      const secondsAhead = (i * 20) / 63
      const at = start.map((value, k) => value + (away[k] / Math.hypot(...away)) * Math.tan((1700 * secondsAhead) / RADIUS)) as Vec3
      await ground.prepare(tileAt('moon', at, 16), 3)
      path.push({ position: above(at, ground.height(at, 3) + 100), secondsAhead })
    }
    const interest = view(path[0].position, { path })
    const { cover, maxErrorRadians, order } = await settle(interest, 1)
    expect(cover.length).toBeLessThanOrEqual(400)
    expect(levelAt(cover, start)).toBe(16)
    expect(maxErrorRadians).toBeLessThan(12 * PIXEL)
    expect(order.findLastIndex((id) => id.lod === 2) + 1).toBeLessThanOrEqual(16)
    expect(order.findIndex((id) => key(id) === key(tileAt('moon', start, 16))) + 1).toBeLessThanOrEqual(80)
  }, 60_000)
})
