import { describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three'
import { float } from 'three/tsl'
import moonLanding from '../../../public/data/scenarios/moon-landing.json'
import type { PartInstance } from '../../sim/types'
import type { PartDefinition } from '../../sim/vehicle/parts'
import { VehicleStructure } from '../../sim/vehicle/structure'
import { craftOutline, sunCovered } from '../craftShadow'

const { parts, partDefs } = structuredClone(moonLanding.vehicles[0]) as unknown as { parts: PartInstance[]; partDefs: [string, PartDefinition][] }
const craft = new VehicleStructure(parts, new Map(partDefs))
const outline = (orientation: Quaternion) => craftOutline({ parts, partDefs }, {
  orientation: orientation.toArray(),
  centerOfMass: craft.aggregate().centerOfMass,
  groundClearance: craft.groundClearance(),
})
// Mounted 6 m up the stage, which is 8 m long with a bell of 1.92 m; the capsule is 4 m long.
const LENGTH = 4 + 1.92 + 6 + 2

describe('craftOutline', () => {
  it('reaches from the ground a landed craft stands on to its nose', () => {
    const { foot, nose, radius } = outline(new Quaternion())
    expect(foot.z - radius).toBeCloseTo(-craft.groundClearance(), 6)
    expect(nose.z + radius - (foot.z - radius)).toBeCloseTo(LENGTH, 6)
    expect(radius).toBe(1.6)
  })

  it('turns with the craft about its centre of mass', () => {
    const turn = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 1.1)
    const upright = outline(new Quaternion())
    const { foot, nose } = outline(turn)
    expect(foot.distanceTo(upright.foot.applyQuaternion(turn))).toBeCloseTo(0, 9)
    expect(nose.distanceTo(upright.nose.applyQuaternion(turn))).toBeCloseTo(0, 9)
  })

  it('stands a craft without parts on its tracked point', () => {
    const { foot, nose, radius } = craftOutline(undefined, { orientation: [0, 0, 0, 1] })
    expect(foot.z - radius).toBeCloseTo(0, 9)
    expect(nose.z + radius).toBeCloseTo(16, 9)
  })
})

/** Works out a shader expression of single numbers here, so that the test runs the shader's own formula. */
function evaluate(node: unknown): number {
  const { value, node: held, op, method, aNode, bNode, cNode } = node as Partial<Record<string, unknown>>
  if (typeof value === 'number') return value
  if (held) return evaluate(held)
  const [a, b, c] = [aNode, bNode, cNode].map((input) => input ? evaluate(input) : NaN)
  switch (op ?? method) {
    case '+': return a + b
    case '-': return a - b
    case '*': return a * b
    case '/': return a / b
    case 'abs': return Math.abs(a)
    case 'min': return Math.min(a, b)
    case 'oneMinus': return 1 - a
    case 'smoothstep': {
      const t = Math.min(1, Math.max(0, (c - a) / (b - a)))
      return t * t * (3 - 2 * t)
    }
    default: throw new Error(`Cannot work out ${op ?? method}`)
  }
}

describe('sunCovered', () => {
  const SUN = 0.00465
  const RADIUS = 1.6
  const covered = (aside: number, distance: number, halfLength: number) =>
    evaluate(sunCovered(float(aside), float(distance), float(RADIUS), float(halfLength), float(SUN)))
  // Seen from its side and end on.
  const SIDE = LENGTH / 2

  it.each([SIDE, RADIUS])('is whole in the middle while the craft looks wider than the sun, half length %f m', (halfLength) => {
    for (const distance of [0, 30, 300]) expect(covered(0, distance, halfLength)).toBeCloseTo(1, 6)
    expect(covered(RADIUS, 30, halfLength)).toBeCloseTo(0.5, 6)
    expect(covered(RADIUS + 0.2, 30, halfLength)).toBe(0)
  })

  it.each([SIDE, RADIUS])('fades as the craft gets small before the sun, half length %f m', (halfLength) => {
    let last = 1
    for (const distance of [500, 1000, 2000, 10_000, 100_000]) {
      const sun = distance * SUN
      // The craft's outline over the sun's disc.
      const share = 4 * RADIUS * Math.min(halfLength, sun) / (Math.PI * sun ** 2)
      const middle = covered(0, distance, halfLength)
      expect(middle).toBeLessThan(last)
      expect(middle).toBeGreaterThan(share * 0.6)
      expect(middle).toBeLessThan(share * 1.1)
      last = middle
    }
    expect(last).toBeLessThan(0.0001)
  })
})
