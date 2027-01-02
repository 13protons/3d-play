// Writes public/audio/drift.mid: five quiet minutes for coasting between worlds.
// Any music program can open and change the result.
//   node scripts/audio/writeDrift.mjs
import { writeFileSync } from 'node:fs'
import midi from '@tonejs/midi'

const BPM = 76
const BEAT = 60 / BPM
const score = new midi.Midi()
score.header.setTempo(BPM)
score.header.name = 'Drift'

// Always the same small unevenness, as no player is a machine.
let seed = 1969
const uneven = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1

const track = (name, program, channel) => {
  const t = score.addTrack()
  t.name = name
  t.instrument.number = program
  t.channel = channel
  return (note, beat, beats, loud) =>
    t.addNote({ name: note, time: Math.max(0, beat * BEAT + 0.008 * uneven()), duration: beats * BEAT, velocity: Math.min(1, loud * (1 + 0.08 * uneven())) })
}
const play = {
  piano: track('piano', 0, 0), cellos: track('cellos', 42, 1), violins: track('violins', 48, 2), organ: track('organ', 19, 3),
  harp: track('harp', 46, 4), horn: track('horn', 60, 5), bass: track('bass', 43, 6), tick: track('tick', 115, 7),
}

// Two bars each: organ | cellos | violins | the repeating figure's notes, low to high
const CHORDS = {
  Db: ['C#2', 'G#2 F3', 'F4 C5', 'C#3 G#3 C4 D#4 F4'],
  Bbm: ['A#1', 'F2 C#3', 'C#4 G#4', 'A#2 F3 G#3 C#4 D#4'],
  Gb: ['F#1', 'C#3 A#3', 'F4 A#4', 'F#2 C#3 A#3 C#4 F4'],
  Absus: ['G#1', 'D#3 G#3', 'C#4 D#4', 'G#2 D#3 G#3 C#4 D#4'],
  Ab: ['G#1', 'D#3 G#3', 'C4 D#4', 'G#2 D#3 G#3 A#3 C4'],
  DbF: ['F2', 'C#3 G#3', 'F4 G#4', 'F3 G#3 C#4 D#4 G#4'],
  Ebm: ['D#2', 'A#2 F#3', 'F4 A#4', 'D#3 A#3 C#4 F4 F#4'],
  Fm: ['F1', 'C3 G#3', 'D#4 C5', 'F2 C3 G#3 C4 D#4'],
  // The one borrowed chord: a shadow passing, so that what follows is a relief.
  Gbm: ['F#1', 'C#3 A3', 'D#4 A4', 'F#2 C#3 A3 C#4 D#4'],
}
// Eight bars each, with the tune that fits: note:beats, r = rest
const PHRASES = {
  home: [['Db', 'Bbm', 'Gb', 'Absus'], 'G#4:3 C#5:1 C5:4  A#4:3 C5:1 G#4:4  F4:3 G#4:1 A#4:2 C#5:2  D#5:6 r:2'],
  lift: [['Gb', 'DbF', 'Ebm', 'Absus'], 'C#5:3 F5:1 D#5:2 C#5:2  G#4:3 C#5:1 F5:4  F#5:3 F5:1 C#5:2 A#4:2  A#4:4 C#5:2 r:2'],
  far: [['Bbm', 'Gb', 'Fm', 'Ab'], 'F5:4 D#5:2 C#5:2  C#5:3 A#4:1 G#4:4  G#4:3 C5:1 D#5:4  D#5:2 C5:6'],
  light: [['Gb', 'Gbm', 'DbF', 'Absus'], 'A#4:4 C#5:4  A4:4 C#5:2 D#5:2  F5:6 C#5:2  D#5:4 r:4'],
}
// Who plays, and how loud; `tune` is the instrument that leads. The music grows by
// adding players, never by hurrying.
const FORM = [
  ['home', { piano: 0.34, organ: 0.45 }],
  ['home', { piano: 0.36, organ: 0.5, cellos: 0.3, tick: 0.3 }],
  ['home', { piano: 0.34, organ: 0.55, cellos: 0.36, tick: 0.35, tune: ['piano', 0.52] }],
  ['lift', { piano: 0.36, organ: 0.55, cellos: 0.4, tick: 0.35, violins: 0.26, tune: ['piano', 0.56] }],
  ['far', { piano: 0.34, organ: 0.55, violins: 0.32, tick: 0.35, tune: ['cellos', 0.62] }],
  ['light', { piano: 0.3, organ: 0.5, cellos: 0.36, violins: 0.34 }],
  ['home', { piano: 0.3, organ: 0.4, tune: ['piano', 0.42] }],
  ['home', { harp: 0.36, organ: 0.55, cellos: 0.4, bass: 0.34, tick: 0.35, tune: ['horn', 0.5] }],
  ['lift', { piano: 0.34, harp: 0.38, organ: 0.65, cellos: 0.48, bass: 0.42, violins: 0.3, tick: 0.4, tune: ['violins', 0.6] }],
  ['far', { piano: 0.32, harp: 0.36, organ: 0.6, cellos: 0.46, bass: 0.38, tick: 0.35, tune: ['violins', 0.54] }],
  ['light', { piano: 0.3, organ: 0.5, cellos: 0.38, violins: 0.3, tune: ['horn', 0.38] }],
  ['home', { piano: 0.32, organ: 0.45, tune: ['piano', 0.4] }],
]
// Which of a chord's notes each half beat takes; the harp's answers the piano's.
const FIGURE = { piano: [0, 2, 3, 2, 4, 2, 3, 2, 1, 2, 3, 2, 4, 3, 2, 3], harp: [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1] }
/** Cellos lead an octave lower, where they sing. */
const OCTAVES = { cellos: -1, horn: -1 }
const shift = (note, octaves) => note.replace(/\d/, (d) => Number(d) + octaves)

FORM.forEach(([name, players], section) => {
  const [chords, tune] = PHRASES[name]
  const from = section * 32
  chords.forEach((chord, c) => {
    const at = from + c * 8
    const [low, middle, high, figure] = CHORDS[chord]
    const notes = figure.split(' ')
    // Each pair of chords leans in, then lets go.
    const lean = c % 2 === 0 ? 1 : 0.9
    if (players.organ) play.organ(low, at, 8.1, players.organ)
    if (players.cellos) for (const n of middle.split(' ')) play.cellos(n, at, 8.2, players.cellos * lean)
    if (players.violins) for (const n of high.split(' ')) play.violins(n, at, 8.2, players.violins * lean)
    if (players.bass) for (const beat of [0, 3, 4, 7]) play.bass(shift(low, low.endsWith('1') ? 0 : -1), at + beat, 0.9, players.bass * (beat ? 0.75 : 1))
    for (const who of ['piano', 'harp']) {
      if (players[who]) FIGURE[who].forEach((n, i) => play[who](notes[n], at + i / 2, Math.min(4, 8 - i / 2), players[who] * lean * (i === 0 ? 1.15 : i % 4 === 0 ? 1 : 0.82)))
    }
    if (players.tick) for (const beat of [1, 3, 5, 7]) play.tick('E5', at + beat, 0.25, players.tick * (beat % 4 === 1 ? 1 : 0.8))
  })
  if (!players.tune) return
  const [lead, loud] = players.tune
  let beat = from
  for (const step of tune.trim().split(/\s+/)) {
    const [note, beats] = step.split(':')
    if (note !== 'r') play[lead](shift(note, OCTAVES[lead] ?? 0), beat, Number(beats) * 1.02, loud)
    beat += Number(beats)
  }
})

writeFileSync('public/audio/drift.mid', score.toArray())
console.log(`${score.duration.toFixed(1)} s, ${score.tracks.map((t) => `${t.name} ${t.notes.length}`).join(', ')}`)
