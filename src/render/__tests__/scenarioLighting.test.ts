import { describe, expect, it } from 'vitest'
import innerSolarSystem from '../../../public/data/scenarios/inner-solar-system.json'
import moonLanding from '../../../public/data/scenarios/moon-landing.json'
import sunEarthMoon from '../../../public/data/scenarios/sun-earth-moon.json'
import twoStageAscent from '../../../public/data/scenarios/two-stage-ascent.json'
import { SECTOR_SIZE } from '../../sim/constants'
import { sunCoverageFraction, type Vec3 } from '../lighting'

const absolute = ({ position }: { position: { sector: number[]; local: number[] } }) =>
  position.sector.map((s, i) => s * SECTOR_SIZE + position.local[i]) as Vec3

describe('scenario starts', () => {
  it.each([innerSolarSystem, moonLanding, sunEarthMoon, twoStageAscent])(
    '$id starts with the Moon in sunlight, not in the shadow of Earth',
    ({ bodies }) => {
      const coverage = sunCoverageFraction(absolute(bodies.moon), absolute(bodies.sun), 696_000_000, [
        { id: 'earth', position: absolute(bodies.earth), radius: 6_371_000 },
      ])
      expect(coverage).toBe(0)
    },
  )
})
