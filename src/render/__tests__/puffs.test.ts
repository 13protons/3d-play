import { Mesh, Vector3 } from 'three'
import { expect, it } from 'vitest'
import { fromBodyFixed } from '../../sim/terrain/bodyFrame'
import { buildPuffs } from '../puffs'

const body = { rotationPhase: 1, angularVelocity: 1e-3, axialTilt: 23 }
const nozzle = new Vector3(0, -5, 0)
// Climbs 100 m a second from a spot that turns with the planet.
const climb = (t: number) => fromBodyFixed([0, 6.4e6 + 100 * t, 3e6], body, t)

/** Where a puff is drawn, from the craft. */
function seen(puffs: ReturnType<typeof buildPuffs>, slot: number, time: number) {
  const mesh = new Mesh()
  puffs.place(mesh, climb(time))
  mesh.updateMatrixWorld()
  const { array } = puffs.geometry.attributes.puff
  return new Vector3(array[slot * 4], array[slot * 4 + 1], array[slot * 4 + 2]).applyMatrix4(mesh.matrixWorld)
}

it('leaves smoke where the engine was, and lets it turn with the planet', () => {
  const puffs = buildPuffs()
  puffs.update(body, 10, climb, nozzle)
  expect(puffs.geometry.instanceCount).toBe(1)
  expect(seen(puffs, 0, 10).distanceTo(nozzle)).toBeLessThan(0.1)
  // One long frame leaves as many as many short ones.
  puffs.update(body, 12, climb, nozzle)
  expect(puffs.geometry.instanceCount).toBe(61)
  const turned = new Vector3(...fromBodyFixed([0, 6.4e6 + 1000, 3e6], body, 12)).sub(new Vector3(...climb(12)))
  expect(seen(puffs, 0, 12).distanceTo(turned)).toBeLessThan(6)
  // Nothing while the engine is off, and no line across the gap after it.
  puffs.update(body, 20, climb, null)
  puffs.update(body, 20.1, climb, nozzle)
  expect(puffs.geometry.instanceCount).toBe(64)
})

it('starts anew when the clock goes back or another planet takes over', () => {
  const puffs = buildPuffs()
  puffs.update(body, 10, climb, nozzle)
  puffs.update(body, 5, climb, null)
  expect(puffs.geometry.instanceCount).toBe(0)
  puffs.update(body, 6, climb, nozzle)
  puffs.update({ ...body }, 7, climb, null)
  expect(puffs.geometry.instanceCount).toBe(0)
})
