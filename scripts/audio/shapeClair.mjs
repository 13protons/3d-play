// Writes public/audio/clair-de-lune.mid: bars 1 to 50, given the loudness, breath
// and pedal that the notes alone lack. Bar 51 brings back the opening, so
// starting over from there goes on as Debussy does.
//   node scripts/audio/shapeClair.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import midi from '@tonejs/midi'

const source = new midi.Midi(readFileSync('scripts/audio/clair-de-lune-mutopia-1778.mid'))
const BARS = 50
const { ppq } = source.header
const BAR = 4.5 * ppq
const THIRD = BAR / 3

// [bar, quarter notes a minute, loudness], with smooth change between
const SHAPE = [
  [1, 58, 0.34], [3, 62, 0.38], [7, 60, 0.36], [8.7, 48, 0.3], [9, 60, 0.34], [12, 63, 0.4], [14.6, 50, 0.32],
  [15, 58, 0.36], [18, 62, 0.42], [19, 66, 0.44], [22, 74, 0.56], [24.5, 76, 0.66], [25, 68, 0.62], [26.9, 44, 0.3],
  [27, 70, 0.34], [30, 74, 0.38], [35, 76, 0.44], [37, 80, 0.5], [40.5, 82, 0.66], [41, 76, 0.64], [42.8, 58, 0.4],
  [43, 62, 0.34], [46, 62, 0.34], [48, 58, 0.32], [50, 50, 0.28], [51, 40, 0.24],
]
function shapeAt(ticks) {
  const bar = 1 + ticks / BAR
  const i = Math.max(0, SHAPE.findLastIndex(([from]) => from <= bar))
  const [from, tempo, loud] = SHAPE[i]
  const [to, nextTempo, nextLoud] = SHAPE[i + 1] ?? [from + 1, tempo, loud]
  const t = (bar - from) / (to - from)
  return { tempo: tempo + (nextTempo - tempo) * t, loud: loud + (nextLoud - loud) * t }
}

const out = new midi.Midi()
out.header.fromJSON({ ...source.header.toJSON(), name: 'Clair de lune', keySignatures: [], tempos: Array.from({ length: BARS * 3 }, (_, i) => ({ ticks: i * THIRD, bpm: shapeAt(i * THIRD).tempo })) })
const piano = out.addTrack()
piano.name = 'piano'

const notes = source.tracks.flatMap((track, hand) => track.notes.map((n) => ({ hand, midi: n.midi, ticks: n.ticks, long: n.durationTicks }))).filter((n) => n.ticks < BARS * BAR)
const together = Map.groupBy(notes, (n) => n.ticks)
// The pedal changes with the bass: on any third of a bar where a low note sounds anew.
const pedals = [...new Set([...notes.filter((n) => n.midi < 58 && n.ticks % THIRD === 0).map((n) => n.ticks), ...Array.from({ length: BARS + 1 }, (_, i) => i * BAR)])].sort((a, b) => a - b)

for (const [ticks, chord] of [...together].sort(([a], [b]) => a - b)) {
  const { loud, tempo } = shapeAt(ticks)
  chord.sort((a, b) => a.midi - b.midi)
  const top = chord.at(-1)
  const second = ppq * (tempo / 60)
  chord.forEach((n, i) => {
    // The tune is the highest note, unless that is only part of a running figure.
    const running = n.long <= ppq / 4
    const weight = running ? 0.72 : n === top ? 1.25 : n === chord[0] && n.midi < 50 ? 1 : 0.8
    const pedalUp = pedals.find((p) => p > ticks) ?? BARS * BAR
    piano.addNote({
      midi: n.midi,
      // Big chords open from the bottom, as hands do.
      ticks: Math.round(ticks + (chord.length > 3 ? i * 0.012 * second : 0)),
      durationTicks: Math.max(n.long, pedalUp - ticks),
      velocity: Math.min(1, loud * weight * (ticks % BAR === 0 ? 1.05 : 1)),
    })
  })
}
writeFileSync('public/audio/clair-de-lune.mid', out.toArray())
console.log(`${out.duration.toFixed(1)} s, ${piano.notes.length} notes`)
