import { expect, it } from 'vitest'
import { SPEED_OF_SOUND } from '../../sim/vehicle/aero'
import { bellAim, craftHeat, skinAim, warmed } from '../heat'

/** Pressure of the oncoming air, and Mach number, at a height and speed over Earth. */
const at = (height: number, speed: number) => [0.5 * 1.225 * Math.exp(-height / 7200) * speed ** 2, speed / SPEED_OF_SOUND] as const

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

it('lets what falls off keep the heat it had', () => {
  const craft = craftHeat()
  craft.of('burning')
  craft.of('unused')
  craft.update(0, {}, new Map())
  craft.update(30, { dynamicPressure: 9200, mach: 20 }, new Map([['burning', 1]]))
  const stage = craftHeat(craft)
  expect(stage.of('burning').bell).toBeGreaterThan(1400)
  expect(stage.of('unused').bell).toBeLessThan(300)
  expect(stage.skin.hottest).toBe(craft.skin.hottest)
  stage.update(30, {}, new Map())
  stage.update(90, {}, new Map())
  expect(craft.of('burning').bell).toBeGreaterThan(1400)
  // Paused.
  craft.update(29.98, {}, new Map([['burning', 1]]))
  expect(craft.of('burning').bell).toBeGreaterThan(1400)
  // Started again.
  craft.update(0, {}, new Map())
  expect(craft.of('burning').bell).toBe(290)
})
