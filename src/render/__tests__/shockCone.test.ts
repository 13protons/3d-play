import { expect, it } from 'vitest'
import { cloudOf, shoulders } from '../shockCone'

const part = (z: number, radius: number, length: number, shape: 'cone' | 'cylinder' | 'box' = 'cylinder', x = 0) =>
  ({ position: [x, 0, z] as [number, number, number], render: { shape, radius, length } })

it('puts a cloud at each place where a craft stops widening', () => {
  const craft = [part(-8, 1.5, 15), part(8, 0.95, 3, 'cone'), part(5, 0.95, 2.5), part(2, 1.5, 2.5), part(-14, 3, 2, 'box', 2)]
  expect(shoulders(craft)).toEqual([{ z: 6.5, radius: 0.95 }, { z: 3.25, radius: 1.5 }])
  // A pod on its own has no hull behind its shoulder.
  expect(shoulders([part(0, 0.95, 3, 'cone')])).toEqual([])
})

it('only shows near Mach 1, in thick air, flying nose first', () => {
  expect(cloudOf({ mach: 0.97, pressureRatio: 0.5, windAngle: 0.02 }).density).toBe(1)
  for (const not of [{ mach: 0.7 }, { mach: 1.2 }, { pressureRatio: 0.05 }, { windAngle: 1.5 }, { mach: undefined }])
    expect(cloudOf({ mach: 0.97, pressureRatio: 0.5, windAngle: 0, ...not }).density).toBe(0)
})
