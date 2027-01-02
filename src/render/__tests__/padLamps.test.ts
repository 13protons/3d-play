import { expect, it } from 'vitest'
import { Matrix4, Vector3 } from 'three'
import { lampsOn, lampStrength, LAMPS, padLamps, placePadLamps } from '../padLamps'

it('lights the pad from dusk to dawn, from where its masts are', () => {
  expect(lampsOn(0.5)).toBe(0)
  expect(lampsOn(0.07)).toBeCloseTo(0.5)
  expect(lampsOn(-0.3)).toBe(1)

  placePadLamps(new Matrix4().makeTranslation(1000, 0, 0), -0.3)
  expect(padLamps.places[3].value).toEqual(LAMPS[3].clone().add(new Vector3(1000, 0, 0)))
  expect(lampStrength()).toBeGreaterThan(0)
})
