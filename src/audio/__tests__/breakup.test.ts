import { describe, expect, it } from 'vitest'
import { crash, decouple, junctionsBetween, separate, type Junction, type SoundPart } from '../breakup'

const part = (id: string, y: number, mass: number, more: Partial<SoundPart> = {}): SoundPart => ({ id, at: [0, y, 0], mass, thrust: 0, drag: 0, radius: 2, ...more })
const craft = [part('capsule', 20, 1000, { radius: 1, parent: 'tank' }), part('tank', 10, 8000, { parent: 'engine' }), part('engine', 0, 2000)]
const steady = () => 0.5
const breaks = (hits: ReturnType<typeof crash>) => hits.filter((h) => h.file.startsWith('break-'))

describe('crash', () => {
  it('breaks every part where it sits, lowest first', () => {
    const broken = breaks(crash(craft, [0, 1, 0], steady)).sort((a, b) => a.after - b.after)
    expect(broken.map((h) => h.at[1])).toEqual([0, 10, 20])
    const noseFirst = breaks(crash(craft, [0, -1, 0], steady)).sort((a, b) => a.after - b.after)
    expect(noseFirst.map((h) => h.at[1])).toEqual([20, 10, 0])
  })

  it('gives heavy parts a lower sound', () => {
    const [tank, engine, capsule] = breaks(crash(craft, [0, 1, 0], steady))
    expect(tank.rate).toBeLessThan(engine.rate)
    expect(engine.rate).toBeLessThan(capsule.rate)
  })

  it('stays as loud, and affordable, with a hundred parts', () => {
    const many = breaks(crash(Array.from({ length: 100 }, (_, i) => part(`${i}`, i, 500)), [0, 1, 0], steady))
    expect(many).toHaveLength(24)
    expect(many.reduce((sum, h) => sum + h.volume ** 2, 0)).toBeCloseTo(1, 6)
  })
})

describe('separate', () => {
  const joint = (radius: number): Junction => ({ at: [0, 15, 0], axis: [0, 1, 0], radius })
  const bolts = (radius: number) => separate(joint(radius), steady).filter((h) => h.file === 'staging-bolts')

  it('is deeper, longer and has more bolts the wider the joint', () => {
    const [small, usual, big] = [0.5, 1.6, 5].map(bolts)
    expect(small[0].rate).toBeGreaterThan(usual[0].rate)
    expect(usual[0].rate).toBeCloseTo(1)
    expect(big[0].rate).toBeLessThan(usual[0].rate)
    expect(small[0].length!).toBeLessThan(usual[0].length!)
    expect(big[0].length!).toBeGreaterThan(usual[0].length!)
    expect(small.length).toBeLessThan(big.length)
  })

  it('spreads the bolts round the rim, whichever way the joint faces', () => {
    for (const axis of [[0, 1, 0], [0, 0, 1], [1, 0, 0]] as const) {
      const rim = separate({ at: [1, 2, 3], axis, radius: 5 }, steady).filter((h) => h.file === 'staging-bolts')
      expect(new Set(rim.map(({ at }) => at.map((x) => x.toFixed(2)).join())).size).toBe(rim.length)
      for (const { at } of rim) {
        const out = [at[0] - 1, at[1] - 2, at[2] - 3]
        expect(Math.hypot(...out)).toBeCloseTo(5)
        expect(out[0] * axis[0] + out[1] * axis[1] + out[2] * axis[2]).toBeCloseTo(0)
      }
    }
  })
})

describe('decouple', () => {
  it('finds the joint between what goes and what stays, as wide as its narrower side', () => {
    expect(junctionsBetween(craft, new Set(['tank', 'engine']))).toEqual([{ at: [0, 15, 0], axis: [0, 1, 0], radius: 1 }])
    expect(junctionsBetween(craft, new Set(['engine']))).toMatchObject([{ radius: 2 }])
  })

  it('rattles each dropped part, and is silent when nothing drops', () => {
    const rattles = decouple(craft, new Set(['tank', 'engine']), steady).filter((h) => h.length === 0.8)
    expect(rattles.map((h) => h.at[1])).toEqual([10, 0])
    expect(decouple(craft, new Set(), steady)).toEqual([])
  })
})
