import { expect, it } from 'vitest'
import { bellAim, craftHeat, skinAim, warmed } from '../heat'

/** Pressure of the oncoming air, and Mach number, at a height and speed over Earth. */
const at = (height: number, speed: number) => [0.5 * 1.225 * Math.exp(-height / 7200) * speed ** 2, speed / 300] as const

it('makes the skin glow on reentry but not on the way up', () => {
  expect(skinAim(...at(60e3, 6500))).toBeGreaterThan(1700)
  expect(skinAim(...at(60e3, 6500))).toBeLessThan(2300)
  expect(skinAim(...at(12e3, 450))).toBeLessThan(780)
  expect(skinAim(...at(50e3, 1700))).toBeLessThan(1000)
  // On the Moon there is no air.
  expect(skinAim()).toBe(skinAim(0, 20))
})

it('warms faster than it cools, by time and not by frames', () => {
  const hot = bellAim(1)
  expect(warmed(290, hot, 5)).toBeCloseTo(warmed(warmed(290, hot, 2), hot, 3))
  expect(warmed(290, hot, 15)).toBeGreaterThan(1300)
  expect(warmed(hot, bellAim(0), 5)).toBeGreaterThan(1000)
  expect(warmed(hot, bellAim(0), 1e6)).toBeCloseTo(290)
})

it('keeps the heat of a part when the craft changes, and cools what no longer burns', () => {
  const craft = craftHeat()
  const upper = craft.of('upper', { exitZ: -1, exitRadius: 0.5 })
  craft.update(100, {}, new Map([['upper', 1]]))
  craft.update(130, {}, new Map([['upper', 1]]))
  expect(upper.bell).toBeGreaterThan(1400)
  expect(craft.of('upper')).toBe(upper)
  craft.update(200, {}, new Map())
  expect(upper.bell).toBeLessThan(320)
})

it('starts only the engines of a dropped stage hot', () => {
  const stage = craftHeat(1400)
  expect(stage.of('engine', { exitZ: -1, exitRadius: 0.5 }).bell).toBe(1400)
  expect(stage.of('tank').bell).toBeLessThan(300)
})
