import { describe, expect, it } from 'vitest'
import { crash, decouple, type SoundPart } from '../breakup'

const part = (id: string, y: number, mass: number): SoundPart => ({ id, at: [0, y, 0], mass, thrust: 0, drag: 0 })
const craft = [part('capsule', 20, 1000), part('tank', 10, 8000), part('engine', 0, 2000)]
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

describe('decouple', () => {
  it('bangs once for each dropped part', () => {
    expect(decouple(craft.slice(1), steady).filter((h) => h.file === 'staging-bolts')).toHaveLength(2)
    expect(decouple([], steady)).toEqual([])
  })
})
