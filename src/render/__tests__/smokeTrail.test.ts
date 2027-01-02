import { Group, Vector3 } from 'three'
import { expect, it } from 'vitest'
import { fromBodyFixed } from '../../sim/terrain/bodyFrame'
import { buildSmoke, POINTS, shareRolling, between } from '../smokeTrail'

const body = { rotationPhase: 1, angularVelocity: 1e-3, axialTilt: 23 }
const nozzle = new Vector3(0, -5, 0)
const jet = { way: new Vector3(0, -1, 0), thrust: 1.2e6 }
const [Y, Z] = [6.4e6, 3e6]
const ground = Math.hypot(Y, Z)
// Climbs from a spot that turns with the planet.
const climb = (speed: number) => (t: number) => fromBodyFixed([0, Y + speed * t, Z], body, t)

/** Where a point of the column is drawn, from the craft, and how much smoke it has. */
function seen({ place, points }: ReturnType<typeof buildSmoke>, index: number, craft: [number, number, number]) {
  const group = new Group()
  place(group, craft)
  group.updateMatrixWorld()
  const data = points.image.data as Float32Array
  return { at: new Vector3(...data.subarray(index * 8, index * 8 + 3)).applyMatrix4(group.matrixWorld), smoke: data[index * 8 + 5] }
}
// Never less than one, as the renderer must have something to draw.
const shown = (smoke: ReturnType<typeof buildSmoke>) => smoke.column.geometry.drawRange.count / 6

it('draws a column from where the engine was, which turns with the planet, up to where it is', () => {
  const smoke = buildSmoke()
  const path = climb(1000)
  for (let t = 10; t <= 12; t += 1 / 60) smoke.update(body, t, path, nozzle, jet)
  smoke.update(body, 12, path, nozzle, jet)
  const turned = new Vector3(...fromBodyFixed([0, Y + 10_000, Z], body, 12)).sub(new Vector3(...path(12)))
  expect(seen(smoke, 0, path(12)).at.distanceTo(turned)).toBeLessThan(6)
  expect(seen(smoke, shown(smoke), path(12)).at.distanceTo(nozzle)).toBeLessThan(0.5)
})

it('leaves no smoke across the time that the engine was off', () => {
  const smoke = buildSmoke()
  for (const t of [10, 10.1, 10.2]) smoke.update(body, t, climb(100), nozzle, jet)
  smoke.update(body, 10.3, climb(100), null, jet)
  const end = shown(smoke)
  expect(seen(smoke, end, climb(100)(10.3)).smoke).toBe(0)
  for (const t of [20, 20.1, 20.2]) smoke.update(body, t, climb(100), t === 20 ? null : nozzle, jet)
  expect(seen(smoke, end + 1, climb(100)(20.2)).smoke).toBe(0)
  expect(seen(smoke, end + 2, climb(100)(20.2)).smoke).toBeGreaterThan(0)
})

it('keeps the cloud on the ground and the whole column while the craft climbs out of the air', () => {
  const smoke = buildSmoke()
  const path = (t: number) => fromBodyFixed([0, Y + 6 + 5 * t * t, Z + (Z / Y) * 5 * t * t], body, t)
  for (let t = 0; t < 78; t += 1 / 30) smoke.update(body, t, path, nozzle, jet, ground)
  // Those with a size.
  const rolled = [...smoke.cloud.geometry.attributes.puffRoll.array].filter((v, i) => i % 4 === 3 && v > 0).length
  expect(rolled).toBeGreaterThan(80)
  expect(shown(smoke)).toBeLessThan(POINTS - 1)
  expect(seen(smoke, 0, [0, 0, 0]).smoke).toBe(0)
})

it('starts anew when the clock goes back or another planet takes over', () => {
  const smoke = buildSmoke()
  for (const t of [10, 11]) smoke.update(body, t, climb(100), nozzle, jet)
  smoke.update(body, 5, climb(100), null, jet)
  expect(shown(smoke)).toBe(1)
  for (const t of [6, 7]) smoke.update(body, t, climb(100), nozzle, jet)
  expect(shown(smoke)).toBeGreaterThan(1)
  smoke.update({ ...body }, 7, climb(100), null, jet)
  expect(shown(smoke)).toBe(1)
})

it('rolls more smoke over the ground the nearer that is and the slower the craft leaves', () => {
  const jet = 3700
  expect(shareRolling(jet, 0, 300)).toBe(1)
  expect(shareRolling(jet, 50, 0)).toBe(1)
  expect(shareRolling(jet, 50, 10)).toBeGreaterThan(shareRolling(jet, 50, 40))
  expect(shareRolling(jet, 50, 10)).toBeGreaterThan(shareRolling(jet, 200, 10))
  expect(shareRolling(jet, 500, 100)).toBe(0)
  // A jet that blows level never gets there, which makes it endlessly far.
  expect(shareRolling(jet, Infinity, 10)).toBe(0)
})

it('fills the time without frames, as in the map, with the path between its ends', () => {
  const smoke = buildSmoke()
  // As the store gives it: right only around the last frame.
  const near = (frame: number) => (t: number) => Math.abs(t - frame) < 0.02 ? climb(100)(t) : ([NaN, NaN, NaN] as [number, number, number])
  for (const t of [10, 10.016, 18]) smoke.update(body, t, near(t), nozzle, jet)
  const count = shown(smoke)
  expect(count).toBeGreaterThan(100)
  for (let i = 1; i <= count; i++) expect(seen(smoke, i, [0, 0, 0]).at.distanceTo(seen(smoke, i - 1, [0, 0, 0]).at)).toBeLessThan(8)
  // Too long to tell: it begins anew there.
  smoke.update(body, 90, near(90), nozzle, jet)
  expect(shown(smoke)).toBeLessThan(count + 4)
  expect(between({ at: [0, 0, 0], speed: [2, 0, 0] }, { at: [4, 4, 0], speed: [2, 4, 0] }, 2, 0.5)).toEqual([2, 1, 0])
})

it('keeps the first smoke on the ground for over a minute of hovering', () => {
  const smoke = buildSmoke()
  const still = (t: number) => fromBodyFixed([0, Y + 20, Z], body, t)
  for (let t = 0; t < 75; t += 1 / 30) smoke.update(body, t, still, nozzle, jet, ground)
  const { array } = smoke.cloud.geometry.attributes.puff
  const moments = Array.from({ length: array.length / 4 }, (_, i) => array[i * 4 + 3])
  expect(moments[0]).toBeLessThan(0.1)
  expect(Math.max(...moments)).toBeGreaterThan(74)
})

it('stays as it is while paused, also with the jet blowing up, and a relit engine leaves the old smoke alone', () => {
  const smoke = buildSmoke()
  const data = smoke.points.image.data as Float32Array
  const rising = { ...jet, way: jet.way.clone().negate() }
  let t = 10
  for (; t < 14; t += 1 / 30) smoke.update(body, t, climb(100), nozzle, rising)
  const before = data.slice()
  for (let i = 0; i < 3; i++) smoke.update(body, t - 1 / 30, climb(100), nozzle, rising)
  expect(data).toEqual(before)
  expect(data.some(Number.isNaN)).toBe(false)
  const old = Math.max(...data.filter((_, i) => i % 8 === 4))
  smoke.update(body, t, climb(100), null, rising)
  for (const later of [2, 2.05]) smoke.update(body, t + later, climb(100), nozzle, rising)
  expect(Math.max(...data.filter((_, i) => i % 8 === 4))).toBeGreaterThan(old + 400)
})
