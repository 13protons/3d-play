import { describe, expect, it } from 'vitest'
import { Box3 } from 'three'
import { PART_IDS, PART_SPECS } from '../assemblies'

describe('PART_SPECS', () => {
  it('provides the three two-stage-ascent parts', () => {
    expect([...PART_IDS].sort()).toEqual(['booster', 'capsule', 'upper'])
  })

  it('every spec builds finite, non-empty geometry from its defaults', () => {
    for (const id of PART_IDS) {
      const spec = PART_SPECS[id]
      const box = new Box3().setFromObject(spec.build(spec.defaults as never))
      expect(box.isEmpty(), `${id} produced empty geometry`).toBe(false)
      for (const v of [box.min, box.max]) {
        expect(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)).toBe(true)
      }
    }
  })

  it('booster body radius ≈ 2 and its nozzle extends past the aft face (z < -6)', () => {
    const spec = PART_SPECS.booster
    const box = new Box3().setFromObject(spec.build(spec.defaults))
    expect(box.max.x).toBeCloseTo(2, 0)
    expect(box.min.z).toBeLessThan(-6) // nozzle bell hangs below the -length/2 = -6 face
  })

  it('capsule spans ±2 on Z with radius ≈ 1.6', () => {
    const spec = PART_SPECS.capsule
    const box = new Box3().setFromObject(spec.build(spec.defaults))
    expect(box.max.z).toBeCloseTo(2, 1)
    expect(box.max.x).toBeCloseTo(1.6, 0)
  })

  it('defaults match the render block in two-stage-ascent.json', () => {
    expect(PART_SPECS.booster.defaults.radius).toBe(2)
    expect(PART_SPECS.booster.defaults.length).toBe(12)
    expect(PART_SPECS.upper.defaults.radius).toBe(1.6)
    expect(PART_SPECS.upper.defaults.length).toBe(8)
  })
})
