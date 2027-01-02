import { Vector3 } from 'three'

const [point, axis, nearest] = [new Vector3(), new Vector3(), new Vector3()]

/** How far from the origin, going towards `way`, one leaves a round-ended rod from `foot` to `nose` around it. */
export function nearestOutside(way: Vector3, foot: Vector3, nose: Vector3, radius: number): number {
  axis.subVectors(nose, foot)
  const inside = (distance: number) => {
    point.copy(way).setLength(distance)
    const along = Math.min(1, Math.max(0, nearest.subVectors(point, foot).dot(axis) / Math.max(axis.lengthSq(), 1e-6)))
    return point.distanceTo(nearest.copy(foot).addScaledVector(axis, along)) < radius
  }
  let [near, far] = [0, Math.max(foot.length(), nose.length()) + radius]
  for (let i = 0; i < 20; i++) {
    const middle = (near + far) / 2
    if (inside(middle)) near = middle
    else far = middle
  }
  return far
}
