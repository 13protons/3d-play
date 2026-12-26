import { describe, expect, it } from 'vitest'
import { nozzleExitRadius, nozzleExitZ } from '../nozzle'

// The numbers below are the two engine parts in two-stage-ascent.json, and the
// expectations are derived from buildStage() in the part builders:
//   throat at -length/2, bell length radius * 1.2, exit radius radius * 0.7.
// A regression here means the plume no longer starts at the nozzle's mouth.
describe('nozzleExitZ', () => {
  it('lands on the booster bell mouth, not its attachment point', () => {
    // radius 2, length 12: aft face at -6, bell opens a further 2.4 aft.
    expect(nozzleExitZ(12, 2)).toBe(-8.4)
  })

  it('lands on the upper stage bell mouth', () => {
    // radius 1.6, length 8: aft face at -4, bell opens a further 1.92 aft.
    expect(nozzleExitZ(8, 1.6)).toBeCloseTo(-5.92, 10)
  })

  it('sits aft of the attachment point by the full bell length', () => {
    // Guards the bug directly: a plume anchored at the attachment point would
    // make this difference zero, and the cone would render inside the bell.
    const attachmentZ = -12 / 2
    expect(attachmentZ - nozzleExitZ(12, 2)).toBeCloseTo(2 * 1.2, 10)
  })
})

describe('nozzleExitRadius', () => {
  it('matches the bell mouth the builders revolve', () => {
    expect(nozzleExitRadius(2)).toBeCloseTo(1.4, 10)
    expect(nozzleExitRadius(1.6)).toBeCloseTo(1.12, 10)
  })
})
