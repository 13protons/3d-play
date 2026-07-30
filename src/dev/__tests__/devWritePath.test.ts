import { describe, expect, it } from 'vitest'
import { resolveWritePath } from '../devWritePath'

describe('resolveWritePath', () => {
  it('accepts an allowlisted part mesh path', () => {
    expect(resolveWritePath('models/parts/booster.glb')).toEqual({
      ok: true,
      relative: 'models/parts/booster.glb',
    })
  })

  it('accepts an allowlisted scenario path', () => {
    expect(resolveWritePath('data/scenarios/my-scene.json')).toEqual({
      ok: true,
      relative: 'data/scenarios/my-scene.json',
    })
  })

  it('rejects a missing path', () => {
    expect(resolveWritePath(null).ok).toBe(false)
    expect(resolveWritePath('').ok).toBe(false)
  })

  it('rejects an absolute posix path', () => {
    expect(resolveWritePath('/etc/passwd').ok).toBe(false)
  })

  it('rejects an absolute windows path', () => {
    expect(resolveWritePath('C:/Windows/system32/x.dll').ok).toBe(false)
  })

  it('rejects traversal out of the allowlisted prefix', () => {
    expect(resolveWritePath('models/parts/../../../etc/passwd').ok).toBe(false)
  })

  it('rejects backslash traversal', () => {
    expect(resolveWritePath('models\\parts\\..\\..\\etc\\passwd').ok).toBe(false)
  })

  it('normalizes backslash separators on an accepted path', () => {
    // Task 2 joins `relative`, never the raw request, so the normalized value
    // must come back out — not the input string.
    expect(resolveWritePath('models\\parts\\booster.glb')).toEqual({
      ok: true,
      relative: 'models/parts/booster.glb',
    })
  })

  it('rejects a path outside the allowlist', () => {
    expect(resolveWritePath('src/main.tsx').ok).toBe(false)
    expect(resolveWritePath('index.html').ok).toBe(false)
  })

  it('rejects a directory rather than a file', () => {
    expect(resolveWritePath('models/parts/').ok).toBe(false)
  })

  it('explains why it rejected', () => {
    const result = resolveWritePath('src/main.tsx')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('models/parts/')
  })
})
