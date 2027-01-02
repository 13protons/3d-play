import { existsSync } from 'node:fs'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { WARP_RATES } from '../../sim/warp'
import { HITS } from '../../audio/craftSound'
import { motorRate, playTimeSpeed, SOUNDS, soundFor, startInterfaceSounds } from '../interfaceSounds'

const press = vi.hoisted(() => vi.fn())
vi.mock('../../audio/service', () => ({ audio: () => ({ press, prepare() {} }) }))
afterAll(() => vi.unstubAllGlobals())

interface Fake {
  tag: string
  attributes?: Record<string, string>
  parent?: Fake
}

/** Just enough of an element for `soundFor`, as the tests run without a browser. */
function element({ tag, attributes = {}, parent }: Fake): Element {
  const matches = (one: string) => (one.startsWith('[') ? one.slice(1, -1) in attributes : one === tag || (one === 'a[href]' && tag === 'a' && 'href' in attributes))
  const self = {
    dataset: { sound: attributes['data-sound'] },
    getAttribute: (name: string) => attributes[name] ?? null,
    closest: (selector: string): Element | null => (selector.split(', ').some(matches) ? (self as unknown as Element) : parent ? element(parent).closest(selector) : null),
  }
  return self as unknown as Element
}
const at = (tag: string, attributes?: Record<string, string>, parent?: Fake) => soundFor(element({ tag, attributes, parent }))

describe('motorRate', () => {
  it('rises with every speed, by less than an octave in all', () => {
    const rates = WARP_RATES.map((_, i) => motorRate(i))
    expect(rates).toEqual([...new Set(rates)].sort((a, b) => a - b))
    expect(rates.at(-1)! / rates[0]).toBeLessThan(2)
  })
})

describe('soundFor', () => {
  it('clicks for buttons and links, and is silent elsewhere', () => {
    expect(at('b', {}, { tag: 'button' })).toBe('press')
    expect(at('a', { href: '/x' })).toBe('press')
    expect(at('p')).toBeNull()
  })

  it('switches by the state the button is leaving', () => {
    expect(at('button', { 'aria-pressed': 'false' })).toBe('on')
    expect(at('button', { 'aria-expanded': 'true' })).toBe('off')
  })

  it('lets an element choose for itself and all inside it', () => {
    expect(at('button', { 'data-sound': 'confirm', 'aria-pressed': 'true' })).toBe('confirm')
    expect(at('button', {}, { tag: 'div', attributes: { 'data-sound': 'none' } })).toBeNull()
  })
})

describe('playTimeSpeed', () => {
  it('runs the motor up for faster time and down for slower', () => {
    vi.stubGlobal('AudioContext', class {})
    vi.stubGlobal('document', { addEventListener() {} })
    startInterfaceSounds()
    playTimeSpeed(5, 1)
    playTimeSpeed(1, 5)
    expect(press.mock.calls.map(([file, , rate]) => [file, rate])).toEqual([['time-faster', motorRate(1)], ['time-slower', motorRate(0)]])
  })
})

it('has a file for every button sound and every hit', () => {
  for (const file of [...Object.values(SOUNDS).flat(), ...HITS]) expect(existsSync(`public/audio/${file}.ogg`), file).toBe(true)
})
