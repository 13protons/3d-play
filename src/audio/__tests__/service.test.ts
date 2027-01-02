import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CraftSound } from '../craftSound'
import type { Mixer } from '../mixer'
import { Orchestra } from '../orchestra'
import { MusicPlayer } from '../player'
import { CraftVoice, playSoon } from '../service'

const flush = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('CraftVoice', () => {
  const part = { id: 'a', at: [0, 0, 0] as [number, number, number], mass: 1, thrust: 1, drag: 1, radius: 1 }
  const hit = { file: 'crash', at: [0, 0, 0] as [number, number, number], after: 0, rate: 1, volume: 1 }
  const fake = () => ({ setParts: vi.fn(), strike: vi.fn(), update: vi.fn(), remove: vi.fn() })

  it('keeps the parts for sounds that load later, and drops what broke before', async () => {
    const sound = fake()
    const voice = new CraftVoice({ state: 'running' } as AudioContext, Promise.resolve(sound as unknown as CraftSound))
    voice.setParts([part])
    voice.strike([hit])
    await flush()
    expect(sound.setParts).toHaveBeenCalledWith([part])
    expect(sound.strike).not.toHaveBeenCalled()
    voice.strike([hit])
    expect(sound.strike).toHaveBeenCalledOnce()
  })

  it('saves nothing up while the browser keeps the page silent', async () => {
    const sound = fake()
    const voice = new CraftVoice({ state: 'suspended' } as AudioContext, Promise.resolve(sound as unknown as CraftSound))
    await flush()
    voice.strike([hit])
    expect(sound.strike).not.toHaveBeenCalled()
  })

  it('leaves no sound behind when removed before it loads', async () => {
    const sound = fake()
    new CraftVoice({ state: 'running' } as AudioContext, Promise.resolve(sound as unknown as CraftSound)).remove()
    await flush()
    expect(sound.remove).toHaveBeenCalledOnce()
  })
})

describe('playSoon', () => {
  it.each([[100, 1], [2000, 0]])('after %i ms of loading plays %i times', async (wait, times) => {
    const once = vi.fn()
    const mixer = { load: () => new Promise((done) => setTimeout(done, wait)), once, context: { resume: async () => {} } }
    void playSoon(mixer as unknown as Mixer, 'click-1', 1, 1)
    await vi.advanceTimersByTimeAsync(wait)
    expect(once).toHaveBeenCalledTimes(times)
  })
})

describe('MusicPlayer', () => {
  const setup = () => {
    const gain = { value: 1, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} }
    const context = { currentTime: 0, createMediaElementSource: () => ({ connect() {} }) }
    const element = { paused: true, ended: false, loop: true, error: null as unknown, src: '', currentTime: 0, getAttribute: () => null, pause() { this.paused = true }, async play() { this.paused = false } }
    vi.stubGlobal('Audio', function () { return element })
    vi.stubGlobal('fetch', async (url: string) => ({ ok: true, arrayBuffer: async () => url }))
    const orchestra = { ended: false, setIntensity() {}, setScore: vi.fn(), play: vi.fn(), stop: vi.fn() }
    let arrive = () => {}
    vi.spyOn(Orchestra, 'load').mockReturnValue(new Promise((done) => (arrive = () => done(orchestra as unknown as Orchestra))))
    return { player: new MusicPlayer({ context, tune: { gain } } as unknown as Mixer), context, element, orchestra, arrive: () => arrive() }
  }

  it('plays what was asked for once the instruments arrive, and only the newest', async () => {
    const { player, orchestra, arrive } = setup()
    player.play('drift.mid')
    player.play('clair-de-lune.mid')
    await flush()
    expect(player.playing).toBe(false)
    arrive()
    await flush()
    expect(orchestra.setScore.mock.calls).toEqual([['/audio/clair-de-lune.mid']])
    expect(orchestra.play).toHaveBeenCalledWith(true)
    expect(player.playing).toBe(true)
  })

  it('forgets a piece that is stopped before it could start', async () => {
    const { player, orchestra, arrive } = setup()
    player.play('drift.mid')
    player.stop(1)
    arrive()
    await flush()
    expect(orchestra.play).not.toHaveBeenCalled()
  })

  it('tells of an end, but not of a stop', async () => {
    const { player, context, element } = setup()
    const ended = (player.onEnded = vi.fn())
    player.play('affirmations.mp3')
    await flush()
    player.stop(1)
    context.currentTime = 2
    await vi.advanceTimersByTimeAsync(200)
    expect([element.paused, player.playing, ended.mock.calls.length]).toEqual([true, false, 0])
    player.play('affirmations.mp3')
    await flush()
    expect(element.loop).toBe(false)
    element.ended = true
    await vi.advanceTimersByTimeAsync(200)
    expect([player.playing, ended.mock.calls.length]).toEqual([false, 1])
  })

  it('tells of a piece that cannot be played as of one that ended, and fetches it afresh next time', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { player, element } = setup()
    const ended = (player.onEnded = vi.fn())
    player.play('affirmations.mp3')
    await flush()
    element.error = { code: 2 }
    await vi.advanceTimersByTimeAsync(200)
    expect([player.playing, ended.mock.calls.length, error.mock.calls.length]).toEqual([false, 1, 1])
    element.getAttribute = () => '/audio/affirmations.mp3' as unknown as null
    element.src = ''
    player.play('affirmations.mp3')
    expect(element.src).toBe('/audio/affirmations.mp3')

    element.error = null
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }))
    player.play('drift.mid')
    await flush()
    expect(ended).toHaveBeenCalledTimes(2)
    // One that fails after something newer was asked for is not what ended.
    player.play('drift.mid')
    player.play('affirmations.mp3')
    await flush()
    expect([player.playing, ended.mock.calls.length]).toEqual([true, 2])
  })
})
