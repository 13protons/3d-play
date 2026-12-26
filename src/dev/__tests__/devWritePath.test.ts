import { describe, expect, it } from 'vitest'
import { requestedWritePath, resolveWritePath } from '../devWritePath'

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

describe('requestedWritePath', () => {
  // The URL the client actually produces: encodeURIComponent escapes the
  // separators, and URLSearchParams gives them straight back.
  it('round-trips the escaped path a client sends', () => {
    const url = `/__dev/write?path=${encodeURIComponent('models/parts/booster.glb')}`
    expect(url).toContain('%2F') // the escaping is really under test
    expect(requestedWritePath(url)).toEqual({ ok: true, value: 'models/parts/booster.glb' })
  })

  it('decodes exactly once, so a double-encoded traversal never becomes ".."', () => {
    // %252e%252e is "%2e%2e" after one decode and ".." after two. One decode
    // leaves it a literal filename; a second would manufacture a traversal.
    const once = requestedWritePath('/__dev/write?path=models%2Fparts%2F%252e%252e%2Fx.glb')
    expect(once).toEqual({ ok: true, value: 'models/parts/%2e%2e/x.glb' })
    // Proof the danger is real if this ever decodes twice: the validator would
    // then have to be the only thing standing in the way.
    expect(decodeURIComponent('models/parts/%2e%2e/x.glb')).toBe('models/parts/../x.glb')
    expect(resolveWritePath('models/parts/../x.glb').ok).toBe(false)
    // ...whereas the once-decoded form is a legal, contained filename.
    expect(resolveWritePath('models/parts/%2e%2e/x.glb').ok).toBe(true)
  })

  it('keeps a literal percent in a filename usable', () => {
    // A second decodeURIComponent would throw URIError on "%2 " / "%zz" and turn
    // an ordinary name into a 400.
    const url = `/__dev/write?path=${encodeURIComponent('models/parts/100%-scale.glb')}`
    expect(requestedWritePath(url)).toEqual({ ok: true, value: 'models/parts/100%-scale.glb' })
  })

  it('refuses a missing, repeated, or unparseable path', () => {
    expect(requestedWritePath('/__dev/write')).toEqual({ ok: false, reason: 'path is required' })
    expect(requestedWritePath('/__dev/write?path=a.glb&path=b.glb')).toEqual({
      ok: false,
      reason: 'path must be given exactly once',
    })
  })

  it('reads the query from the mount-stripped url Connect passes through', () => {
    // Connect leaves req.url as "/?path=..." once the mount path is removed.
    expect(requestedWritePath('/?path=models%2Fparts%2Fupper.glb')).toEqual({
      ok: true,
      value: 'models/parts/upper.glb',
    })
  })
})
