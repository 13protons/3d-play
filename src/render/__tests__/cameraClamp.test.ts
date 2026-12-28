import { describe, expect, it } from 'vitest'
import { PerspectiveCamera, Vector3 } from 'three'
import { OrbitControls } from 'three-stdlib'
import type { Vec3 } from '../../sim/terrain/cube'
import { clampOutsideSphere, orbitOverGround } from '../cameraClamp'

describe('clampOutsideSphere', () => {
  it('pushes a point inside the sphere out to its surface along the same radial', () => {
    const point = new Vector3(2, 0, 0)
    clampOutsideSphere(point, 0, 0, 0, 10)
    expect(point.length()).toBeCloseTo(10, 6)
    expect(point.x).toBeCloseTo(10, 6)
  })

  it('leaves a point outside the sphere untouched', () => {
    const point = new Vector3(20, 0, 0)
    clampOutsideSphere(point, 0, 0, 0, 10)
    expect(point.x).toBe(20)
  })

  it('clamps against an off-origin centre, preserving direction', () => {
    // 2 units below an off-origin centre, inside radius 4 → pushed to 4 below it.
    const point = new Vector3(5, 3, 0)
    clampOutsideSphere(point, 5, 5, 0, 4)
    expect(point.x).toBeCloseTo(5, 6)
    expect(point.y).toBeCloseTo(1, 6)
  })
})

describe('orbitOverGround', () => {
  const MOON = 1_737_000
  /** The craft is at the origin, 6 m over the ground; up is y. */
  const CENTRE: Vec3 = [0, -MOON - 6, 0]

  function view(tilt: number) {
    const camera = new PerspectiveCamera()
    camera.position.set(0, 10_000 * Math.sin(tilt), 10_000 * Math.cos(tilt))
    const controls = new OrbitControls(camera)
    controls.enableDamping = true
    controls.maxDistance = 10_000
    return { camera, controls }
  }
  const height = ({ position }: PerspectiveCamera) => position.distanceTo(new Vector3(...CENTRE)) - MOON

  it('keeps a camera 10 km out over the ground, and as far out, through four fast drags down, on hills too, looking at the craft', () => {
    const hills = (out: Vec3) => {
      const [x, , z] = out.map((value) => value / Math.hypot(...out) * MOON)
      return 800 * Math.cos(x / 900) * Math.cos(z / 900) - 900
    }
    for (const hill of [() => 0, hills]) {
      const { camera, controls } = view(0.4)
      let lowest = Infinity
      for (let frame = 0; frame < 240; frame++) {
        // A drag's own update, and drei's before ours.
        controls.setPolarAngle(Math.PI)
        controls.setAzimuthalAngle(frame)
        controls.update()
        orbitOverGround(controls, CENTRE, (out) => MOON + hill(out))
        const { x, y, z } = camera.position
        lowest = Math.min(lowest, height(camera) - hill([x - CENTRE[0], y - CENTRE[1], z - CENTRE[2]]))
        const aim = camera.getWorldDirection(new Vector3())
        expect(aim.angleTo(camera.position.clone().negate())).toBeLessThan(1e-6)
      }
      expect(lowest).toBeGreaterThan(1.99)
      expect(lowest).toBeLessThan(2.01)
      expect(Math.abs(camera.position.length() - 10_000)).toBeLessThan(1)
    }
  })

  it('keeps the closest zoom when dragged into the ground', () => {
    const { camera, controls } = view(0.4)
    camera.position.setLength(18)
    controls.minDistance = 18
    for (let frame = 0; frame < 60; frame++) {
      controls.setPolarAngle(Math.PI)
      orbitOverGround(controls, CENTRE, () => MOON)
      expect(camera.position.length()).toBeGreaterThan(17.99)
    }
    expect(height(camera)).toBeCloseTo(2, 1)
  })

  it('frees a camera straight below a high craft', () => {
    const { camera, controls } = view(-Math.PI / 2)
    const centre: Vec3 = [0, -MOON - 8000, 0]
    const heightNow = () => camera.position.distanceTo(new Vector3(...centre)) - MOON
    orbitOverGround(controls, centre, () => MOON)
    expect(camera.position.length()).toBeCloseTo(10_000, 0)
    expect(heightNow()).toBeCloseTo(2, 0)
    for (let frame = 0; frame < 100; frame++) {
      controls.setPolarAngle(1)
      orbitOverGround(controls, centre, () => MOON)
    }
    expect(controls.getPolarAngle()).toBeCloseTo(1, 2)
    expect(camera.position.length()).toBeCloseTo(10_000, 0)
  })

  it('gives back the view after a frame that draws a falling craft in the ground', () => {
    const { camera, controls } = view(0.3)
    camera.position.setLength(62)
    orbitOverGround(controls, CENTRE, () => MOON)
    const before = camera.position.clone()
    const deep: Vec3 = [0, -MOON + 110, 0]
    const kept = orbitOverGround(controls, deep, () => MOON, true)
    expect(camera.position.distanceTo(new Vector3(...deep)) - MOON).toBeCloseTo(2, 3)
    camera.position.copy(kept!)
    expect(orbitOverGround(controls, CENTRE, () => MOON)).toBeNull()
    expect(camera.position.distanceTo(before)).toBeLessThan(1e-6)
  })

  it('leaves a camera over low ground where the controls put it', () => {
    const { camera, controls } = view(0)
    orbitOverGround(controls, CENTRE, () => MOON - 3000)
    expect(camera.position.y).toBeCloseTo(0, 6)
    expect(camera.position.z).toBeCloseTo(10_000, 6)
  })
})
