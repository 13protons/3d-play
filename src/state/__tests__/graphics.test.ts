import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('resolution setting', () => {
  const saved = new Map<string, string>()

  beforeEach(() => {
    saved.clear()
    vi.resetModules()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => saved.get(key) ?? null,
        setItem: (key: string, value: string) => void saved.set(key, value),
      },
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  it('cycles through every cap and remembers the choice', async () => {
    const { useGraphicsStore } = await import('../graphics')
    const seen = [useGraphicsStore.getState().resolutionCap]
    for (let i = 0; i < 3; i++) {
      useGraphicsStore.getState().cycleResolution()
      seen.push(useGraphicsStore.getState().resolutionCap)
    }
    expect(seen).toEqual([1.5, 2, 1, 1.5])

    useGraphicsStore.getState().cycleResolution()
    vi.resetModules()
    const reloaded = await import('../graphics')
    expect(reloaded.useGraphicsStore.getState().resolutionCap).toBe(2)
  })
})
