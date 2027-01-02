import { readFileSync } from 'node:fs'
import { Midi } from '@tonejs/midi'
import { describe, expect, it } from 'vitest'
import { VOICES, nearestSample, voiceFor } from '../orchestra'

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
  })
})
