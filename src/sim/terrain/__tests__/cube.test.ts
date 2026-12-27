import { describe, expect, it } from 'vitest'
import {
  CUBE_FACES,
  directionToFace,
  faceToDirection,
  gridToDirection,
  parentKey,
  tileAt,
  tileChildren,
  tileEdgeMeters,
  tileKey,
  tileParent,
} from '../cube'
import type { CubeFace, Vec3 } from '../cube'

/** Largest over smallest solid angle of the cells on an n by n grid over one face. */
function areaRatio(face: CubeFace, n: number): number {
  const at = (x: number, y: number) => faceToDirection(face, (x / n) * 2 - 1, (y / n) * 2 - 1)
  const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const triangle = (a: Vec3, b: Vec3, c: Vec3) => {
    const [p, q] = [minus(b, a), minus(c, a)]
    return Math.hypot(p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]) / 2
  }
  let min = Infinity
  let max = 0
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const area = triangle(at(x, y), at(x + 1, y), at(x + 1, y + 1)) + triangle(at(x, y), at(x + 1, y + 1), at(x, y + 1))
      min = Math.min(min, area)
      max = Math.max(max, area)
    }
  }
  return max / min
}

describe('cube mapping', () => {
  it('round-trips every face, including edges and poles', () => {
    for (const face of CUBE_FACES) for (const u of [-0.99, -0.3, 0, 0.7, 0.99]) for (const v of [-0.99, 0, 0.5, 0.99]) {
      const back = directionToFace(faceToDirection(face, u, v))
      expect(back.face).toBe(face)
      expect(back.u).toBeCloseTo(u, 12); expect(back.v).toBeCloseTo(v, 12)
    }
    expect(directionToFace([0, 1, 0])).toMatchObject({ face: 'py', u: 0, v: 0 })
  })

  it('gives a shared edge or corner exactly the same direction from every face', () => {
    for (const t of [-1, -0.625, 0, 0.3, 1]) expect(faceToDirection('px', 1, t)).toEqual(faceToDirection('nz', -1, t))
    const corner = faceToDirection('px', -1, -1)
    expect(faceToDirection('py', 1, 1)).toEqual(corner)
    expect(faceToDirection('pz', 1, -1)).toEqual(corner)
    expect(new Set(corner.map(Math.abs)).size).toBe(1)
  })

  it('runs on over the next face\'s own grid past each of the 24 face edges', () => {
    const step = 1 / 16
    for (const face of CUBE_FACES) for (const edge of [-1, 1]) for (const alongU of [true, false]) {
      const over = (t: number, by: number) =>
        alongU ? gridToDirection(face, t, edge * (1 + by)) : gridToDirection(face, edge * (1 + by), t)
      const next = directionToFace(over(0, step)).face
      expect(next).not.toBe(face)
      for (const t of [-0.75, 0, 0.5]) {
        expect(over(t, 0)).toEqual(alongU ? faceToDirection(face, t, edge) : faceToDirection(face, edge, t))
        const { face: landed, u, v } = directionToFace(over(t, step))
        expect(landed).toBe(next)
        // One step in from the next face's edge, and as far along it as before.
        const [along, out] = [Math.abs(u), Math.abs(v)].sort((a, b) => a - b)
        expect(out).toBeCloseTo(1 - step, 12)
        expect(along).toBeCloseTo(Math.abs(t), 12)
      }
    }
  })

  it('keeps cells close to equal in area', () => {
    expect(areaRatio('px', 64)).toBeLessThan(1.5)
  })
})

describe('tile ids', () => {
  const id = { bodyId: 'moon', face: 'ny', lod: 4, x: 3, y: 5 } as const

  it('keys a tile by body, data version and address', () => {
    expect(tileKey(id, 'v1')).toBe('moon@v1:ny:4:3:5')
  })

  it('walks the quadtree both ways', () => {
    expect(tileChildren(id).map((child) => [child.lod, child.x, child.y])).toEqual([
      [5, 6, 10], [5, 7, 10], [5, 6, 11], [5, 7, 11],
    ])
    for (const child of tileChildren(id)) expect(tileParent(child)).toEqual(id)
    expect(tileParent({ ...id, lod: 0, x: 0, y: 0 })).toBeNull()
    expect(parentKey(tileKey(id, 'v1'))).toBe(tileKey(tileParent(id)!, 'v1'))
    expect(parentKey(tileKey({ ...id, lod: 0, x: 0, y: 0 }, 'v1'))).toBeNull()
  })

  it('finds the tile under a direction, keeping face edges in range', () => {
    expect(tileAt('moon', faceToDirection('ny', -0.55, 0.3), 4)).toEqual({ ...id, y: 10 })
    expect(tileAt('moon', faceToDirection('px', 1, -1), 2)).toMatchObject({ lod: 2 })
    for (const u of [-1, 1]) {
      const edge = tileAt('moon', faceToDirection('pz', u, u), 3)
      expect(edge.x).toBeGreaterThanOrEqual(0)
      expect(edge.x).toBeLessThan(8)
      expect(edge.y).toBeGreaterThanOrEqual(0)
      expect(edge.y).toBeLessThan(8)
    }
  })

  it('measures a tile edge as its share of a quarter circle', () => {
    expect(tileEdgeMeters(1_737_000, 16)).toBeCloseTo(41.6, 1)
  })
})
