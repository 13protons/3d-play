import { writeFileSync } from 'node:fs'
import midi from '@tonejs/midi'

const PROGRAMS = { piano: 0, cellos: 42, violins: 48, organ: 19, harp: 46, horn: 60, bass: 43, tick: 115, spiccato: 44, snare: 118, timpani: 47 }

/** A score to write by beats: `play.horn('D4', beat, beats, loudness)`, then `save()`. */
export function band(title, bpm, names) {
  const beatLength = 60 / bpm
  const score = new midi.Midi()
  score.header.setTempo(bpm)
  score.header.name = title
  // Always the same small unevenness, as no player is a machine.
  let seed = 1969
  const uneven = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
  const play = Object.fromEntries(
    names.map((name, i) => {
      const t = score.addTrack()
      t.name = name
      t.instrument.number = PROGRAMS[name]
      t.channel = i < 9 ? i : i + 1 // the tenth is for drum kits
      return [name, (note, beat, beats, loud) =>
        t.addNote({ name: note, time: Math.max(0, beat * beatLength + 0.008 * uneven()), duration: beats * beatLength, velocity: Math.min(1, loud * (1 + 0.08 * uneven())) })]
    }),
  )
  /** Each step is note:beats, r = rest. */
  const tune = (name, line, from, loud, octaves = 0, ring = 1.02) => {
    let beat = from
    for (const step of line.trim().split(/\s+/)) {
      const [note, beats] = step.split(':')
      if (note !== 'r') play[name](shift(note, octaves), beat, Number(beats) * ring, loud)
      beat += Number(beats)
    }
  }
  const save = (file) => {
    writeFileSync(file, score.toArray())
    console.log(`${title}: ${score.duration.toFixed(1)} s, ${score.tracks.map((t) => `${t.name} ${t.notes.length}`).join(', ')}`)
  }
  return { play, tune, save }
}

export const shift = (note, octaves) => note.replace(/\d/, (d) => Number(d) + octaves)
