import { describe, expect, it, vi } from 'vitest'

async function framesShown(ticksPerSecond: number, seconds = 10) {
  vi.resetModules()
  const { isFrameDue } = await import('../frameRate')
  let shown = 0
  for (let i = 0; i < ticksPerSecond * seconds; i++) {
    const jitter = i % 2 ? 0.3 : -0.3
    if (isFrameDue(5000 + (i * 1000) / ticksPerSecond + jitter)) shown++
  }
  return shown / seconds
}

describe('isFrameDue', () => {
  it.each([75, 100, 120, 144, 165, 240])('shows about 60 frames a second at %i Hz', async (hz) => {
    const shown = await framesShown(hz)
    expect(shown).toBeGreaterThan(59)
    expect(shown).toBeLessThan(61)
  })

  it.each([30, 50, 59.94, 60, 60.2])('drops nothing at %d Hz', async (hz) => {
    expect(await framesShown(hz)).toBeCloseTo(hz, 0)
  })

  it('gives every loop of one frame the same answer', async () => {
    vi.resetModules()
    const { isFrameDue } = await import('../frameRate')
    expect([isFrameDue(100), isFrameDue(100)]).toEqual([true, true])
    expect([isFrameDue(108), isFrameDue(108)]).toEqual([false, false])
  })
})
