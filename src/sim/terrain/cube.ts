export type Vec3 = [number, number, number]
export type CubeFace = 'px' | 'nx' | 'py' | 'ny' | 'pz' | 'nz'
export const CUBE_FACES: CubeFace[] = ['px', 'nx', 'py', 'ny', 'pz', 'nz']

export interface TileId {
  bodyId: string
  face: CubeFace
  lod: number
  x: number
  y: number
}

// Equal steps in u and v are equal angles, not equal distances on the flat face, which would
// make cells at a face's centre several times the area of those in its corners.
// Math.tan(Math.PI / 4) falls just short of 1, which would give a shared edge a slightly
// different direction on each of its faces.
export const warp = (value: number) => Math.abs(value) === 1 ? value : Math.tan((value * Math.PI) / 4)
const unwarp = (value: number) => (Math.atan(value) * 4) / Math.PI

/** Unit direction of a point on a face; u and v in [-1, 1], and may run slightly past. */
export function faceToDirection(face: CubeFace, u: number, v: number): Vec3 {
  return cubeToDirection(face, warp(u), warp(v), 1)
}

/**
 * `faceToDirection`, except that past an edge it runs on over the next face's own grid. The very
 * same points then lie around the edge for both faces.
 */
export function gridToDirection(face: CubeFace, u: number, v: number): Vec3 {
  const within = (value: number) => Math.max(-1, Math.min(1, value))
  return cubeToDirection(face, warp(within(u)), warp(within(v)), warp(2 - Math.max(1, Math.abs(u), Math.abs(v))))
}

/** Direction of a point of the cube: a and b across the face, and `out` from the centre. */
function cubeToDirection(face: CubeFace, a: number, b: number, out: number): Vec3 {
  const [x, y, z]: Vec3 = face === 'px'
    ? [out, -b, -a]
    : face === 'nx'
      ? [-out, -b, a]
      : face === 'py'
        ? [a, out, b]
        : face === 'ny'
          ? [a, -out, -b]
          : face === 'pz'
            ? [a, -b, out]
            : [-a, -b, -out]
  const length = Math.hypot(x, y, z)
  return [x / length, y / length, z / length]
}

/** The inverse of `faceToDirection`. The direction need not be a unit vector. */
export function directionToFace([x, y, z]: Vec3): { face: CubeFace; u: number; v: number } {
  const ax = Math.abs(x)
  const ay = Math.abs(y)
  const az = Math.abs(z)
  const major = Math.max(ax, ay, az)
  // No direction at all: answer the middle of a face, never NaN.
  if (!(major > 0 && major < Infinity)) return { face: 'px', u: 0, v: 0 }
  const [face, a, b]: [CubeFace, number, number] = ax === major
    ? x >= 0 ? ['px', -z, -y] : ['nx', z, -y]
    : ay === major
      ? y >= 0 ? ['py', x, z] : ['ny', x, -z]
      : z >= 0 ? ['pz', x, -y] : ['nz', -x, -y]
  return { face, u: unwarp(a / major), v: unwarp(b / major) }
}

export function tileKey({ bodyId, face, lod, x, y }: TileId, version: string): string {
  return `${bodyId}@${version}:${face}:${lod}:${x}:${y}`
}

export function tileChildren({ bodyId, face, lod, x, y }: TileId): TileId[] {
  const childLod = lod + 1
  return [
    { bodyId, face, lod: childLod, x: x * 2, y: y * 2 },
    { bodyId, face, lod: childLod, x: x * 2 + 1, y: y * 2 },
    { bodyId, face, lod: childLod, x: x * 2, y: y * 2 + 1 },
    { bodyId, face, lod: childLod, x: x * 2 + 1, y: y * 2 + 1 },
  ]
}

export function tileParent({ bodyId, face, lod, x, y }: TileId): TileId | null {
  if (lod === 0) return null
  return { bodyId, face, lod: lod - 1, x: Math.floor(x / 2), y: Math.floor(y / 2) }
}

/** `tileParent` for a key. */
export function parentKey(key: string): string | null {
  const [body, face, lod, x, y] = key.split(':')
  return lod === '0' ? null : [body, face, Number(lod) - 1, Math.floor(Number(x) / 2), Math.floor(Number(y) / 2)].join(':')
}

export function tileAt(bodyId: string, direction: Vec3, lod: number): TileId {
  const { face, u, v } = directionToFace(direction)
  const count = 2 ** lod
  // The far edge of a face belongs to its last tile.
  const index = (value: number) => Math.min(count - 1, Math.max(0, Math.floor(((value + 1) / 2) * count)))
  return { bodyId, face, lod, x: index(u), y: index(v) }
}

export function tileEdgeMeters(radius: number, lod: number): number {
  return ((Math.PI / 2) * radius) / 2 ** lod
}
