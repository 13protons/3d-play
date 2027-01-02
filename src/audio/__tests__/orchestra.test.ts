import { readFileSync } from 'node:fs'
import { Midi } from '@tonejs/midi'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CUES } from '../flightMusic'
import type { Mixer } from '../mixer'
import { Orchestra, VOICES, nearestSample, voiceFor } from '../orchestra'
import { FLIGHT_VOICES } from '../player'

const samples = JSON.parse(readFileSync('public/audio/orchestra.json', 'utf8')) as Record<string, { midi: number }[]>
const scores = ['ascent', 'drift', 'clair-de-lune', 'gymnopedie-1', 'bach-prelude-1', 'chopin-prelude-4', 'allegretto'].map((name) => new Midi(readFileSync(`public/audio/${name}.mid`)))
const tracks = scores.flatMap((score) => score.tracks)

describe('orchestra', () => {
  it('has a recording within half an octave of every note in the scores', () => {
    for (const track of tracks) {
      const voice = voiceFor(track.name, track.instrument.number)
      expect(voice).toBe(track.name)
      for (const { midi } of track.notes) {
        expect(Math.abs(nearestSample(samples[voice], midi).midi - midi), `${voice} ${midi}`).toBeLessThanOrEqual(7.1)
      }
    }
  })

  it('ends each score on the bar where it starts over', () => {
    const bars = scores.map(({ header, durationTicks }) => {
      const [beats, unit] = header.timeSignatures[0]?.timeSignature ?? [4, 4]
      return Math.round(durationTicks / (header.ppq * beats * (4 / unit)))
    })
    expect(bars).toEqual([64, 96, 50, 78, 35, 14, 277])
  })

  it('uses every voice', () => {
    expect([...new Set(tracks.map((t) => t.name))].sort()).toEqual(Object.keys(VOICES).sort())
  })

  it('finds a voice for instruments it does not have', () => {
    expect(voiceFor('Trumpet in Bb', 56)).toBe('horn')
    expect(voiceFor('', 33)).toBe('bass')
    expect(voiceFor('Lead', 81)).toBe('violins')
    expect(voiceFor('', 4)).toBe('piano')
    expect(voiceFor('Bassoon', 70)).toBe('clarinet')
  })

  it('loads for flight the voices its scores use, and no more', () => {
    const files = Object.values(CUES).map(({ file }) => file).filter((file) => file.endsWith('.mid'))
    const used = files.flatMap((file) => new Midi(readFileSync(`public/audio/${file}`)).tracks.map((track) => track.name))
    expect([...new Set(used)].sort()).toEqual([...FLIGHT_VOICES].sort())
  })
})

describe('Orchestra', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  /** An orchestra on a clock that is moved by hand, where every audio node accepts anything. */
  async function seated() {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', async () => ({ json: async () => samples }))
    const node = (): unknown => new Proxy(() => {}, { get: (_, key) => (key === 'getChannelData' ? () => [] : key === 'value' ? 1 : node()), apply: () => node(), set: () => true })
    const context = new Proxy({ currentTime: 0, sampleRate: 1 }, { get: (own, key) => (key in own ? own[key as 'currentTime'] : node()) })
    const orchestra = await Orchestra.load({ context, tune: node(), glide() {}, load: async () => ({}) } as unknown as Mixer)
    return { orchestra, context }
  }

  it('ends a piece once its last note has died away, and never a repeating one', async () => {
    const { orchestra, context } = await seated()
    const file = readFileSync('public/audio/bach-prelude-1.mid')
    orchestra.setScore(file as unknown as ArrayBuffer)
    orchestra.play(true)
    // Its last note is let go at 127.4 s.
    context.currentTime = 127.9
    expect(orchestra.ended).toBe(false)
    context.currentTime = 133
    expect(orchestra.ended).toBe(true)
    orchestra.stop()
    orchestra.play()
    context.currentTime = 1000
    expect(orchestra.ended).toBe(false)
    orchestra.stop()
  })

  it('refuses a score without a length, which would be scheduled forever', async () => {
    const { orchestra } = await seated()
    const score = new Midi()
    score.addTrack().addNote({ midi: 60, time: 0, duration: 1 })
    score.header.timeSignatures.push({ ticks: 0, timeSignature: [0, 4] })
    expect(() => orchestra.setScore(score.toArray().buffer as ArrayBuffer)).toThrow()
  })
})
