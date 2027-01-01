import { describe, expect, it } from 'vitest'
import { BoxGeometry, ConeGeometry, CylinderGeometry, SphereGeometry, type BufferGeometry } from 'three'
import type { Vec3 } from '../../vehicle/mat3'
import { measure } from '../measure'
import { airLoads, lookUp } from '../table'

const triangles = (...shapes: BufferGeometry[]) => Float32Array.from(shapes.flatMap((shape) => [...shape.toNonIndexed().attributes.position.array]))
const away = (degrees: number): Vec3 => [Math.sin(degrees * Math.PI / 180), 0, Math.cos(degrees * Math.PI / 180)]
const still = { spin: [0, 0, 0] as Vec3, centerOfMass: [0, 0, 0] as Vec3, density: 1, speedOfSound: 340 }

describe('the air on simple shapes', () => {
  it('matches what is known of a ball, from any side', () => {
    const table = measure(triangles(new SphereGeometry(2, 64, 48)), 0.1)
    for (const wind of [away(0), away(37), away(90), away(180)]) {
      const found = lookUp(table, wind)
      // Push along the wind is the ball's outline, and its shelter sucks at two thirds of it.
      expect(-wind[0] * found[0] - wind[2] * found[2]).toBeCloseTo(4 * Math.PI, 0)
      expect(-wind[0] * found[6] - wind[2] * found[8]).toBeCloseTo(4 * Math.PI * 2 / 3, 0)
      // A push through the middle turns nothing.
      for (const k of [3, 4, 5]) expect(Math.abs(found[k])).toBeLessThan(0.1)
    }
  })

  it('measures a tiny ball as well as a big one', () => {
    const table = measure(triangles(new SphereGeometry(0.1, 64, 48)))
    for (const wind of [away(0), away(37), away(90)]) {
      const found = lookUp(table, wind)
      expect((-wind[0] * found[0] - wind[2] * found[2]) / (Math.PI * 0.1 ** 2)).toBeCloseTo(1, 2)
    }
  })

  it('matches a plate square to the wind and at an angle', () => {
    const table = measure(triangles(new BoxGeometry(4, 4, 0.01)), 0.05)
    expect(lookUp(table, away(0))[2] / (-2 * 16)).toBeCloseTo(1, 2)
    expect(lookUp(table, away(30))[2] / (-2 * 16 * 0.75)).toBeCloseTo(1, 1)
  })

  it('matches a cylinder side on and end on', () => {
    const table = measure(triangles(new CylinderGeometry(1, 1, 10, 64).rotateX(Math.PI / 2)), 0.05)
    expect(lookUp(table, away(90))[0] / (-4 / 3 * 2 * 10)).toBeCloseTo(1, 1)
    expect(lookUp(table, away(0))[2] / (-2 * Math.PI)).toBeCloseTo(1, 1)
  })

  it('shelters one part behind another', () => {
    const [front, back] = [new BoxGeometry(2, 2, 1).translate(0, 0, 3), new BoxGeometry(2, 2, 1).translate(0, 0, -3)]
    expect(lookUp(measure(triangles(front, back), 0.05), away(0))[2]).toBeCloseTo(lookUp(measure(triangles(front), 0.05), away(0))[2], 3)
  })
})

describe('a craft in the air', () => {
  // A long body with a wide tail.
  const table = measure(triangles(new CylinderGeometry(0.5, 0.5, 10, 24).rotateX(Math.PI / 2), new BoxGeometry(4, 4, 1).translate(0, 0, -4.5)), 0.05)
  const bare = measure(triangles(new CylinderGeometry(0.5, 0.5, 10, 24).rotateX(Math.PI / 2)), 0.05)
  const turning = (degrees: number, centerOfMass: Vec3, shape = table) =>
    airLoads(shape, { ...still, centerOfMass, velocity: away(degrees).map((value) => value * 200) as Vec3 }).torque[1]

  it('turns its nose into the wind with a wide tail, and away with none and its weight at the back', () => {
    // Flying towards +x of its nose, it must turn about +y to follow.
    expect(turning(10, [0, 0, 3])).toBeGreaterThan(0)
    expect(turning(10, [0, 0, -2], bare)).toBeLessThan(0)
    expect(turning(-10, [0, 0, 3])).toBeLessThan(0)
  })

  it('slows every spin', () => {
    for (const axis of [0, 1, 2]) {
      const spin = [0, 0, 0].map((_, k) => (k === axis ? 1 : 0)) as Vec3
      const flying = { ...still, velocity: [30, 20, 200] as Vec3, centerOfMass: [0, 0, 1] as Vec3 }
      const change = airLoads(table, { ...flying, spin }).torque[axis] - airLoads(table, flying).torque[axis]
      expect(change, `axis ${axis}`).toBeLessThan(0)
    }
  })

  it('has the same loads wherever its origin is', () => {
    const shape = new BoxGeometry(2, 3, 6)
    const [here, there] = [measure(triangles(shape)), measure(triangles(shape.clone().translate(0, 0, 10)))]
    const flying = { ...still, velocity: [60, 20, 200] as Vec3, spin: [0.3, -0.2, 0.1] as Vec3 }
    const a = airLoads(here, flying)
    const b = airLoads(there, { ...flying, centerOfMass: [0, 0, 10] })
    const size = Math.hypot(...a.force)
    for (const k of [0, 1, 2]) {
      expect(Math.abs(a.force[k] - b.force[k]) / size).toBeLessThan(0.02)
      expect(Math.abs(a.torque[k] - b.torque[k]) / size).toBeLessThan(0.05)
    }
  })

  it('pushes a slim nose aside about as hard as slender bodies are known to be, in slow and fast air', () => {
    const nose = measure(triangles(new ConeGeometry(1, 6, 48).rotateX(Math.PI / 2)), 0.05)
    for (const mach of [0.5, 2]) {
      const speed = mach * still.speedOfSound
      const { force } = airLoads(nose, { ...still, velocity: away(2.5).map((value) => value * speed) as Vec3 })
      // 2 per radian on its base, by slender body theory.
      const slope = -force[0] / (0.5 * speed ** 2 * Math.PI * 2.5 * Math.PI / 180)
      expect(slope, `Mach ${mach}`).toBeGreaterThan(1.5)
      expect(slope, `Mach ${mach}`).toBeLessThan(2.3)
    }
  })

  it.each([0, 5, 90, 175, 180])('has the same loads with its origin to one side, at %i° to the wind', (degrees) => {
    const shape = new CylinderGeometry(1.6, 1.6, 8, 24).rotateX(Math.PI / 2)
    const [here, there] = [measure(triangles(shape), 0.1), measure(triangles(shape.clone().translate(3, 2, 0)), 0.1)]
    const flying = { ...still, velocity: away(degrees).map((value) => value * 300) as Vec3, spin: [0.3, -0.2, 0.1] as Vec3 }
    const a = airLoads(here, flying)
    const b = airLoads(there, { ...flying, centerOfMass: [3, 2, 0] })
    const size = Math.hypot(...a.force)
    // Metres: how far from its place the push seems to be.
    for (const k of [0, 1, 2]) expect(Math.abs(a.torque[k] - b.torque[k]) / size, `axis ${k}`).toBeLessThan(0.05)
  })

  it('does nothing without wind', () => {
    expect(airLoads(table, { ...still, velocity: [0, 0, 0] })).toEqual({ force: [0, 0, 0], torque: [0, 0, 0] })
  })
})
