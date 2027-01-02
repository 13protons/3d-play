import { expect, it } from 'vitest'
import { PART_CATALOG } from '../../data/partCatalog'
import type { EngineModule } from '../../sim/vehicle/parts'
import { exhaustOf } from '../exhaust'

const engineOf = (id: string) => PART_CATALOG.get(id)!.modules.find((m): m is EngineModule => m.kind === 'engine')!
const booster = engineOf('booster-engine')

it('is squeezed by thick air and opens as the air thins', () => {
  const [ground, high, vacuum] = [1, 0.1, 0].map((air) => exhaustOf(booster, 1, air))
  expect(ground.spread).toBeLessThan(0)
  expect(ground.farRadius).toBeLessThan(1)
  expect(high.spread).toBeGreaterThan(0.2)
  expect(vacuum.spread).toBeGreaterThan(high.spread)
  expect(vacuum.farRadius).toBeGreaterThan(5)
  // Less gas is squeezed more, and a bell made for a vacuum more than one made for the ground.
  expect(exhaustOf(booster, 0.5, 1).farRadius).toBeLessThan(ground.farRadius)
  expect(exhaustOf(engineOf('upper-engine'), 1, 1).farRadius).toBeLessThan(ground.farRadius)
})

it('has shock diamonds in air, farther apart the thinner it is', () => {
  const ground = exhaustOf(booster, 1, 1)
  expect(ground.diamonds).toBeGreaterThan(0.5)
  // A jet as wide as this one shows one every two to four of its widths.
  expect(ground.diamondGap / 2).toBeGreaterThan(2)
  expect(ground.diamondGap / 2).toBeLessThan(4)
  expect(exhaustOf(booster, 1, 0.3).diamondGap).toBeGreaterThan(ground.diamondGap)
  expect(exhaustOf(booster, 1, 0).diamonds).toBe(0)
})
