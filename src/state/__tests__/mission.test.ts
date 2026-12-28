import { beforeEach, describe, expect, it } from 'vitest'
import { useMissionStore } from '../mission'

const status = () => useMissionStore.getState().status
const report = (bodyId: string, surface: 'flying' | 'landed' | 'crashed') =>
  useMissionStore.getState().report(bodyId, surface)

describe('landing mission', () => {
  beforeEach(() => useMissionStore.getState().start({ title: 'Land on the Moon', landOn: 'moon' }))

  it('succeeds on landing at the target', () => {
    report('moon', 'flying')
    expect(status()).toBe('active')
    report('moon', 'landed')
    expect(status()).toBe('success')
  })

  it('does not count landing somewhere else', () => {
    report('earth', 'landed')
    expect(status()).toBe('active')
  })

  it('fails on a crash and keeps that result', () => {
    report('earth', 'crashed')
    report('moon', 'landed')
    expect(status()).toBe('failed')
  })

  it('fails when the craft is lost after a landing', () => {
    report('moon', 'landed')
    report('moon', 'flying')
    expect(status()).toBe('success')
    report('moon', 'crashed')
    expect(status()).toBe('failed')
  })

  it('stays inactive when the scenario has no mission', () => {
    useMissionStore.getState().start(null)
    report('moon', 'crashed')
    expect(status()).toBe('active')
  })
})
