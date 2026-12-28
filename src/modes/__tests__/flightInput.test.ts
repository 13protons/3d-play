import { describe, expect, it, vi } from 'vitest'
import { dropButtonFocus, isPressOnButton, throttleDirectionForKeyDown, throttleDirectionForKeyUp, throttlePresetForKeyDown } from '../flightInput'

describe('isPressOnButton', () => {
  it('leaves Space to a focused button, and nothing else', () => {
    expect(isPressOnButton({ key: ' ', target: { tagName: 'BUTTON' } })).toBe(true)
    expect(isPressOnButton({ key: ' ', target: { tagName: 'BODY' } })).toBe(false)
    expect(isPressOnButton({ key: ' ', target: null })).toBe(false)
    expect(isPressOnButton({ key: 'z', target: { tagName: 'BUTTON' } })).toBe(false)
  })
})

describe('dropButtonFocus', () => {
  it('takes the focus from a button, and from nothing else', () => {
    const focused = (tagName: string) => ({ tagName, blur: vi.fn() })
    const button = focused('BUTTON')
    const input = focused('INPUT')
    dropButtonFocus(button)
    dropButtonFocus(input)
    dropButtonFocus(null)
    expect(button.blur).toHaveBeenCalledOnce()
    expect(input.blur).not.toHaveBeenCalled()
  })
})

describe('throttleDirectionForKeyDown', () => {
  it('starts throttle-up for plain Z', () => {
    expect(throttleDirectionForKeyDown(0, { key: 'z' })).toBe(1)
  })

  it('ignores screenshot-style system shortcuts using Z', () => {
    expect(throttleDirectionForKeyDown(0, { key: 'z', metaKey: true })).toBe(0)
  })

  it('starts throttle-down for plain X', () => {
    expect(throttleDirectionForKeyDown(0, { key: 'x' })).toBe(-1)
  })

  it('does not use Shift or Control for throttle ramping', () => {
    expect(throttleDirectionForKeyDown(0, { key: 'Shift' })).toBe(0)
    expect(throttleDirectionForKeyDown(0, { key: 'Control' })).toBe(0)
  })
})

describe('throttleDirectionForKeyUp', () => {
  it('stops throttle-up when Z is released', () => {
    expect(throttleDirectionForKeyUp(1, { key: 'z' })).toBe(0)
  })

  it('does not clear throttle-down when Z is released', () => {
    expect(throttleDirectionForKeyUp(-1, { key: 'z' })).toBe(-1)
  })

  it('stops throttle-down when X is released', () => {
    expect(throttleDirectionForKeyUp(-1, { key: 'x' })).toBe(0)
  })
})

describe('throttlePresetForKeyDown', () => {
  it('maps Ctrl+Z to full throttle', () => {
    expect(throttlePresetForKeyDown({ key: 'z', ctrlKey: true })).toBe('full')
  })

  it('maps Ctrl+X to cut throttle', () => {
    expect(throttlePresetForKeyDown({ key: 'x', ctrlKey: true })).toBe('cut')
  })

  it('does not treat plain Z or X as throttle presets', () => {
    expect(throttlePresetForKeyDown({ key: 'z' })).toBe(null)
    expect(throttlePresetForKeyDown({ key: 'x' })).toBe(null)
  })
})
