// Writes public/audio/ascent.mid: two bright, driving minutes for a launch, made
// to be faded in voice by voice. Any music program can open and change the result.
//   node scripts/audio/writeScore.mjs
import { band, shift } from './band.mjs'

const { play, tune, save } = band('Ascent', 138, ['spiccato', 'piano', 'organ', 'cellos', 'tick', 'violins', 'bass', 'harp', 'horn', 'snare', 'timpani'])

// root | the chord, from its lowest note | the drum nearest the root
const CHORDS = {
  D: ['D', 'D3 A3 D4 F#4', 'D2'], A: ['A', 'C#3 A3 C#4 E4', 'A1'], Bm: ['B', 'B2 F#3 B3 D4', 'B1'], G: ['G', 'B2 G3 B3 D4', 'D2'],
  'F#m': ['F#', 'C#3 F#3 A3 C#4', 'F#2'], Em: ['E', 'B2 E3 G3 B3', 'E2'], 'D/F#': ['F#', 'D3 A3 D4 F#4', 'F#2'],
  // Borrowed from the minor: the two steps up that make the return to D shine.
  Bb: ['A#', 'D3 F3 A#3 D4', 'A#1'], C: ['C', 'C3 G3 C4 E4', 'C2'],
}
const THEME = {
  chords: 'D A Bm G D F#m G A Bm G D A Em G A A',
  line: `D4:1.5 A4:2.5   G4:1 F#4:0.5 E4:2.5   F#4:1.5 B4:2.5   A4:1 G4:0.5 D4:2.5
         D4:1.5 A4:2.5   C#5:1.5 A4:2.5   B4:1.5 D5:2.5   C#5:3 A4:1
         D5:1.5 C#5:0.5 B4:2   B4:1.5 A4:0.5 G4:2   A4:1.5 F#4:0.5 D4:2   E4:3 F#4:1
         G4:1.5 F#4:0.5 E4:1 G4:1   B4:1.5 A4:0.5 G4:1 B4:1   C#5:2 E5:2   E5:3 r:1`,
}
const CLIMB = {
  chords: 'G D/F# Em Bm G D/F# A A Bb C D D Bb C A A',
  line: `D5:4   A4:4   B4:2 G4:2   F#4:2 B4:2   D5:3 E5:1   F#5:4   E5:2 C#5:2   E5:4
         F5:2 D5:2   G5:2 E5:2   F#5:3 A5:1   F#5:4   D5:2 F5:2   E5:2 G5:2   A5:4   E5:2 C#5:2`,
}
// Who leads each sixteen bars, and how hard everyone else plays
const FORM = [
  { part: THEME, lead: [['horn', 0.75]], drive: 0.85 },
  { part: THEME, lead: [['violins', 0.62, 1]], drive: 0.92 },
  { part: CLIMB, lead: [['violins', 0.62]], drive: 0.85 },
  { part: THEME, lead: [['horn', 0.85], ['violins', 0.56, 1]], drive: 1 },
]
// The beat everyone shares: three, three and two halves.
const PUSH = [0, 1.5, 3]
const inOctave = (root, octave) => `${root}${octave}`

FORM.forEach(({ part, lead, drive }, section) => {
  const from = section * 64
  const leads = lead.map(([name]) => name)
  part.chords.split(' ').forEach((name, bar) => {
    const [root, chord, drum] = CHORDS[name]
    const at = from + bar * 4
    const notes = chord.split(' ')
    const turn = bar % 8 === 7
    // Short strings never stop: root and chord in turn, leaning on the shared beat.
    const low = inOctave(root, 'AB'.includes(root[0]) ? 2 : 3)
    for (let i = 0; i < 8; i++) {
      const push = PUSH.includes(i / 2)
      play.spiccato(push ? low : notes[1 + (i % 3)], at + i / 2, 0.4, (push ? 0.85 : 0.55) * drive)
      // Quick doubled notes lead into the next bar.
      if (i >= 6 || (bar % 2 === 1 && i >= 4)) play.spiccato(notes[1 + (i % 3)], at + i / 2 + 0.25, 0.2, 0.42 * drive)
    }
    play.organ(low.replace(/\d/, (d) => Math.max(1, d - 1)), at, 4.05, 0.42)
    for (const n of notes.slice(0, 3)) play.cellos(n, at, 4.1, 0.36 * drive)
    ;[2, 3, 1, 2, 3, 1, 2, 3].forEach((n, i) => play.piano(shift(notes[n], 1), at + i / 2, 0.9, (PUSH.includes(i / 2) ? 0.3 : 0.18) * drive))
    for (const beat of [0.5, 1.5, 2.5, 3.5]) play.tick('E5', at + beat, 0.2, 0.4)
    for (const beat of PUSH) play.bass(inOctave(root, 'DEFC'.includes(root[0]) ? 2 : 1), at + beat, beat === 3 ? 0.9 : 1.4, (beat ? 0.5 : 0.65) * drive)
    if (!leads.includes('violins')) for (const n of notes.slice(2)) play.violins(shift(n, 1), at, 4.1, 0.34 * drive)
    if (!leads.includes('horn')) for (const n of notes.slice(1, 3)) play.horn(n, at, 3.9, 0.36 * drive)
    ;(bar % 4 === 3 ? [0, 1, 2, 3, 0, 1, 2, 3] : [0, 1, 2, 3, 2, 1, 2, 3]).forEach((n, i) => play.harp(shift(notes[n], bar % 4 === 3 && i > 3 ? 2 : 1), at + i / 2, 1, (0.36 + 0.02 * i) * drive))
    for (const beat of PUSH) play.timpani(drum, at + beat, 1, (beat ? 0.5 : 0.8) * drive)
    for (const beat of [1, 3]) play.snare('C4', at + beat, 0.3, 0.55 * drive)
    for (const beat of [1.75, 2.5]) play.snare('C4', at + beat, 0.3, 0.22 * drive)
    if (turn) for (let i = 0; i < 6; i++) {
      play.snare('C4', at + 2.25 + i / 4, 0.2, 0.25 + 0.07 * i)
      play.timpani(drum, at + 2.25 + i / 4, 0.5, 0.3 + 0.07 * i)
    }
  })
  for (const [name, loud, octaves = 0] of lead) tune(name, part.line, from, loud, octaves, 0.96)
})

save('public/audio/ascent.mid')
