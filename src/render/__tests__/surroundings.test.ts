import { Color, Mesh, MeshStandardMaterial, Vector3 } from 'three'
import { expect, it } from 'vitest'
import type { BodyMeta } from '../../state/trajectories'
import { lookAround, reflectSurroundings, state } from '../surroundings'

const earth = { id: 'earth', radius: 6.371e6, color: '#4169e1', atmosphereRender: { shellHeight: 1e5 } } as BodyMeta
const moon = { id: 'moon', radius: 1.737e6, color: '#c0c0c0' } as BodyMeta
const degrees = (angle: number) => angle * 180 / Math.PI
const noon = new Vector3(0, 1, 0)

it('puts the horizon and the top of the air where they are seen from the craft', () => {
  lookAround(earth, [0, earth.radius + 10, 0], noon)
  expect(degrees(state.horizon.value)).toBeCloseTo(90, 0)
  expect(state.airTop.value).toBeLessThan(0)

  lookAround(earth, [0, earth.radius + 4e5, 0], noon)
  expect(degrees(state.horizon.value)).toBeCloseTo(109.8, 1)
  expect(degrees(state.airTop.value)).toBeCloseTo(107.1, 1)

  // On the ground rounding can put the craft just under it.
  lookAround(moon, [0, moon.radius - 1, 0], noon)
  expect(degrees(state.horizon.value)).toBe(90)
})

it('lights the ground by day only', () => {
  lookAround(moon, [0, moon.radius, 0], noon)
  expect(state.ground.value.r).toBeCloseTo(new Color('#c0c0c0').r * 1.4)
  // Half the sun covered.
  lookAround(moon, [0, moon.radius, 0], noon, 0.5)
  expect(state.ground.value.r).toBeCloseTo(new Color('#c0c0c0').r * 0.7)
  lookAround(moon, [0, moon.radius, 0], new Vector3(0, -1, 0))
  expect(state.ground.value.r).toBe(0)
})

it('gives parts of one look one copy of it, and leaves the original to the workshop', () => {
  const original = new MeshStandardMaterial()
  const [one, two] = [new Mesh(undefined, original), new Mesh(undefined, original)]
  for (const mesh of [one, two, one]) reflectSurroundings(mesh)
  expect(one.material).not.toBe(original)
  expect(one.material).toBe(two.material)
  expect('envNode' in one.material && !('envNode' in original)).toBe(true)
})
