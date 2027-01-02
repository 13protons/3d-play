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

  it('cycles through every choice and remembers the choice', async () => {
    const { useGraphicsStore } = await import('../graphics')
    const seen = [useGraphicsStore.getState().resolution]
    for (let i = 0; i < 3; i++) {
      useGraphicsStore.getState().cycleResolution()
      seen.push(useGraphicsStore.getState().resolution)
    }
    expect(seen).toEqual([1080, 1440, null, 1080])

    useGraphicsStore.getState().cycleResolution()
    vi.resetModules()
    const reloaded = await import('../graphics')
    expect(reloaded.useGraphicsStore.getState().resolution).toBe(1440)
  })
})

it('renders no more pixels than the setting allows, nor than the screen has', async () => {
  const { renderRatio } = await import('../graphics')
  const screen = (innerWidth: number, innerHeight: number, devicePixelRatio: number) => ({ innerWidth, innerHeight, devicePixelRatio })
  expect(renderRatio(screen(3840, 2160, 1), 1080)).toBeCloseTo(0.5)
  expect(renderRatio(screen(1920, 1080, 2), 1440)).toBeCloseTo(4 / 3)
  expect(renderRatio(screen(1280, 720, 1), 1080)).toBe(1)
  expect(renderRatio(screen(1920, 1080, 2), null)).toBe(2)
  expect(renderRatio(screen(390, 844, 3), 1080)).toBe(1.5)
  expect(renderRatio(screen(390, 844, 3), null)).toBe(2)
})
