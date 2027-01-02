import { describe, expect, it } from 'vitest'
import { noteRate, soundFor } from '../interfaceSounds'

interface Fake {
  tag: string
  attributes?: Record<string, string>
  parent?: Fake
}

/** Just enough of an element for `soundFor`, as the tests run without a browser. */
function element({ tag, attributes = {}, parent }: Fake): Element {
  const matches = (one: string) => (one.startsWith('[') ? one.slice(1, -1) in attributes : one === tag || (one === 'a[href]' && tag === 'a' && 'href' in attributes))
  const self = {
    dataset: { sound: attributes['data-sound'], step: attributes['data-step'] },
    getAttribute: (name: string) => attributes[name] ?? null,
    closest: (selector: string): Element | null => (selector.split(', ').some(matches) ? (self as unknown as Element) : parent ? element(parent).closest(selector) : null),
  }
  return self as unknown as Element
}
const at = (tag: string, attributes?: Record<string, string>, parent?: Fake) => soundFor(element({ tag, attributes, parent }))

describe('noteRate', () => {
  it('climbs with every step, an octave each five', () => {
    const rates = Array.from({ length: 8 }, (_, i) => noteRate(i))
    expect(rates).toEqual([...rates].sort((a, b) => a - b))
    expect(new Set(rates).size).toBe(8)
    expect(noteRate(6) / noteRate(1)).toBeCloseTo(2)
    expect(noteRate(-1)).toBeLessThan(noteRate(0))
  })
})

describe('soundFor', () => {
  it('clicks for buttons and links, and is silent elsewhere', () => {
    expect(at('b', {}, { tag: 'button' })?.sound).toBe('press')
    expect(at('a', { href: '/x' })?.sound).toBe('press')
    expect(at('p')).toBeNull()
  })

  it('switches by the state the button is leaving', () => {
    expect(at('button', { 'aria-pressed': 'false' })?.sound).toBe('on')
    expect(at('button', { 'aria-expanded': 'true' })?.sound).toBe('off')
  })

  it('lets an element choose for itself and all inside it', () => {
    expect(at('button', { 'data-sound': 'note', 'data-step': '3' })).toEqual({ sound: 'note', step: 3 })
    expect(at('button', {}, { tag: 'div', attributes: { 'data-sound': 'none' } })).toBeNull()
  })
})
