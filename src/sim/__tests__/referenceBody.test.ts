import { describe, expect, it } from 'vitest'
import { dominantBody, type BodyInfluence } from '../referenceBody'

const bodies: BodyInfluence[] = [
  { id: 'sun', position: [0, 0, 0] },
  { id: 'earth', position: [1.5e11, 0, 0], soiRadius: 9.29e8 },
  { id: 'moon', position: [1.5e11 + 3.844e8, 0, 0], soiRadius: 6.61e7 },
]

describe('dominantBody', () => {
  it('picks the smallest sphere of influence containing the craft', () => {
    expect(dominantBody([1.5e11 + 3.8e8, 0, 0], bodies, 'earth')).toBe('moon')
    expect(dominantBody([1.5e11 + 7e6, 0, 0], bodies, 'earth')).toBe('earth')
  })

  it('falls back to the body with no limit', () => {
    expect(dominantBody([1e10, 0, 0], bodies, 'earth')).toBe('sun')
  })

  it('does not flicker at the boundary', () => {
    const justOutside: [number, number, number] = [1.5e11 + 3.844e8 - 6.65e7, 0, 0]
    expect(dominantBody(justOutside, bodies, 'moon')).toBe('moon')
    expect(dominantBody(justOutside, bodies, 'earth')).toBe('earth')
  })
})
