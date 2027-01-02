// Writes public/audio/ascent.mid: 16 bars in D minor, made to be faded in voice
// by voice. Any music program can open and change the result.
//   node scripts/audio/writeScore.mjs
import { writeFileSync } from 'node:fs'
import midi from '@tonejs/midi'

const BEAT = 60 / 66
const score = new midi.Midi()
score.header.setTempo(66)
score.header.name = 'Ascent'

const track = (name, program, channel) => {
  const t = score.addTrack()
  t.name = name
  t.instrument.number = program
  t.channel = channel
  return (note, beat, beats, velocity) =>
    t.addNote({ name: note, time: beat * BEAT, duration: beats * BEAT, velocity })
}
const violins = track('violins', 48, 0)
const cellos = track('cellos', 42, 1)
const bass = track('bass', 43, 2)
const horn = track('horn', 60, 3)
const harp = track('harp', 46, 4)
const piano = track('piano', 0, 5)
const timpani = track('timpani', 47, 6)

// One bar each: bass | cellos | violins | harp's rising figure
const bars = [
  ['D2', 'D3 A3', 'F4 A4', 'D3 A3 D4 E4 F4 A4 F4 E4'],
  ['A#1', 'D3 F3', 'F4 A4', 'A#2 F3 A#3 D4 F4 A4 F4 D4'],
  ['F2', 'C3 A3', 'F4 C5', 'F3 C4 F4 G4 A4 C5 A4 F4'],
  ['E2', 'C3 G3', 'G4 C5', 'E3 C4 E4 G4 C5 E5 C5 G4'],
  ['D2', 'D3 A3', 'A4 D5', 'D3 A3 D4 F4 A4 D5 A4 F4'],
  ['G1', 'D3 A#3', 'A#4 D5', 'G2 D3 G3 A#3 D4 F4 D4 A#3'],
  ['A#1', 'F3 A#3', 'A#4 F5', 'A#2 F3 A#3 D4 F4 A#4 F4 D4'],
  ['C2', 'E3 G3', 'G4 E5', 'C3 G3 C4 D4 E4 G4 C5 G4'],
  ['F2', 'C3 A3', 'A4 F5', 'F3 A3 C4 F4 A4 C5 A4 F4'],
  ['E2', 'C3 G3', 'G4 E5', 'E3 G3 C4 E4 G4 C5 G4 E4'],
  ['D2', 'D3 A3', 'A4 F5', 'D3 A3 D4 F4 A4 D5 A4 F4'],
  ['A#1', 'D3 F3', 'A#4 D5', 'A#2 F3 A#3 D4 F4 A#4 F4 D4'],
  ['G1', 'D3 A#3', 'A#4 D5', 'G2 D3 G3 A#3 D4 G4 D4 A#3'],
  ['F2', 'D3 A3', 'A4 D5', 'F3 A3 D4 F4 A4 D5 A4 F4'],
  ['A#1', 'F3 A#3', 'F4 D5', 'A#2 F3 A#3 D4 F4 A#4 F4 D4'],
  ['C2', 'E3 G3', 'G4 C5', 'C3 G3 C4 E4 G4 C5 E5 C5'],
]
bars.forEach(([low, mid, high, figure], bar) => {
  const at = bar * 4
  bass(low, at, 4, 0.55)
  // Long notes breathe: they overlap the next bar a little.
  for (const n of mid.split(' ')) cellos(n, at, 4.15, 0.5 + 0.02 * (bar % 8))
  for (const n of high.split(' ')) violins(n, at, 4.15, 0.45 + 0.03 * (bar % 8))
  figure.split(' ').forEach((n, i) => harp(n, at + i / 2, 1.5, i === 0 ? 0.6 : 0.4 + 0.03 * i))
  timpani(low === 'C2' || low === 'E2' ? 'E2' : 'C#2', at, 2, bar % 4 === 0 ? 0.9 : 0.5)
  if (bar % 4 === 3) [2, 2.5, 3, 3.25, 3.5, 3.75].forEach((b, i) => timpani('C#2', at + b, 1, 0.3 + 0.1 * i))
})

// Each tune: note, beats (r = rest)
const tune = (play, line, velocity, ring = 0.98) => {
  let beat = 0
  for (const step of line.trim().split(/\s+/)) {
    const [note, beats] = step.split(':')
    if (note !== 'r') play(note, beat, Number(beats) * ring, velocity)
    beat += Number(beats)
  }
}
tune(horn, `D3:2 A3:2  A#3:3 A3:1  F3:2 C4:2  G3:4
            D3:2 A3:2  D4:3 C4:1  A#3:2 D4:2  C4:4
            C4:2 F4:2  E4:3 C4:1  D4:2 A3:2  A#3:4
            A#3:2 D4:2  D4:3 C4:1  A#3:2 D4:2  C4:4`, 0.7)
tune(piano, `r:1 A5:1.5 E5:1.5  r:2 D5:2  r:1 C5:1 A4:2  r:2 G5:2
             r:1 F5:1.5 E5:1.5  r:2 D5:2  r:1 A#4:1 F5:2  E5:4
             r:1 A5:1.5 F5:1.5  r:2 G5:2  r:1 F5:1 D5:2  r:4
             r:1 D5:1.5 A#4:1.5  r:2 A4:2  r:1 F4:1 A#4:2  C5:4`, 0.5, 1.4)

writeFileSync('public/audio/ascent.mid', score.toArray())
console.log(`${score.duration.toFixed(1)} s, ${score.tracks.map((t) => `${t.name} ${t.notes.length}`).join(', ')}`)
