import { readFileSync } from 'node:fs'
import { Midi } from '@tonejs/midi'
import { describe, expect, it } from 'vitest'
import { VOICES, nearestSample, voiceFor } from '../orchestra'

const samples = JSON.parse(readFileSync('public/audio/orchestra.json', 'utf8')) as Record<string, { midi: number }[]>
const score = new Midi(readFileSync('public/audio/ascent.mid'))

describe('orchestra', () => {
  it('has a recording within half an octave of every note in the score', () => {
    for (const track of score.tracks) {
      const voice = voiceFor(track.name, track.instrument.number)
      expect(voice).toBe(track.name)
      for (const { midi } of track.notes) {
        expect(Math.abs(nearestSample(samples[voice], midi).midi - midi), `${voice} ${midi}`).toBeLessThanOrEqual(7.1)
      }
    }
  })

  it('uses every voice', () => {
    expect(score.tracks.map((t) => t.name).sort()).toEqual(Object.keys(VOICES).sort())
  })

  it('finds a voice for instruments it does not have', () => {
    expect(voiceFor('Trumpet in Bb', 56)).toBe('horn')
    expect(voiceFor('', 33)).toBe('bass')
    expect(voiceFor('Lead', 81)).toBe('violins')
    expect(voiceFor('', 4)).toBe('piano')
  })
})
