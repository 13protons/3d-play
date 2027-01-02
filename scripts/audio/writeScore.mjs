// Writes public/audio/ascent.mid: two minutes for riding a rocket, made to be
// faded in voice by voice. It has to share the air with an engine, which drowns
// anything short and bright: so a low pulse, and long notes that rise out of the roar.
//   node scripts/audio/writeScore.mjs
import { band, shift } from './band.mjs'

const { play, tune, save } = band('Ascent', 122, ['spiccato', 'organ', 'cellos', 'bass', 'piano', 'violins', 'horn', 'snare', 'timpani'])

// Two bars each: root | organ, in the middle of the roar | cellos | violins, open and high
const CHORDS = {
  Dm: ['D', 'D3 A3 D4', 'D3 F3 A3', 'D5 A5'], Bb: ['A#', 'D3 A#3 D4', 'D3 F3 A#3', 'D5 F5'], Gm: ['G', 'D3 G3 D4', 'D3 G3 A#3', 'D5 G5'],
  F: ['F', 'C3 A3 C4', 'C3 F3 A3', 'C5 F5'], C: ['C', 'C3 G3 C4', 'E3 G3 C4', 'C5 G5'], Eb: ['D#', 'D#3 A#3 D#4', 'D#3 G3 A#3', 'D#5 G5'], A: ['A', 'A2 E3 A3', 'E3 A3 C#4', 'E5 A5'],
}
const THEME = {
  chords: 'Dm Bb Gm Dm Dm Bb F C',
  line: 'D4:3 A4:5   A#4:3 A4:1 F4:4   G4:3 A#4:5   A4:8   D4:3 A4:5   A#4:3 C5:1 D5:4   C5:3 A4:5   G4:3 E4:5',
  // The ground stays on D however the chords move, as the engine stays on.
  ground: 'D',
}
const CLIMB = {
  chords: 'Bb Gm Eb C Bb Gm Eb A',
  line: 'D5:8   D5:3 A#4:5   D#5:8   E5:3 C5:5   F5:8   D5:3 G4:5   G4:3 A#4:5   A4:3 C#5:5',
}
// Each sixteen bars press harder; `fast` doubles the pulse.
const FORM = [
  { part: THEME, drive: 0.8 },
  { part: THEME, drive: 0.9, fast: true, high: true },
  { part: CLIMB, drive: 0.9, high: true },
  { part: THEME, drive: 1, fast: true, high: true, doubled: true },
]
// The beat everyone shares: three, three and two halves.
const PUSH = [0, 1.5, 3]

FORM.forEach(({ part, drive, fast, high, doubled }, section) => {
  const from = section * 64
  const chords = part.chords.split(' ')
  chords.forEach((name, c) => {
    const [root, organ, cellos, violins] = CHORDS[name]
    const at = from + c * 8
    const ground = part.ground ?? root
    const low = `${ground}${ground.startsWith('A') || ground === 'G' ? 1 : 2}`
    for (const n of organ.split(' ')) play.organ(n, at, 8.15, 0.8 * drive)
    play.organ(shift(low, ground === 'C' || ground.startsWith('D') ? 0 : 1), at, 8.15, 0.9 * drive)
    for (const n of cellos.split(' ')) play.cellos(n, at, 8.2, 0.75 * drive)
    if (high) for (const n of violins.split(' ')) play.violins(n, at, 8.2, (doubled ? 0.55 : 0.42) * drive)
    for (const bar of [0, 1]) {
      const start = at + bar * 4
      play.bass(low.endsWith('2') ? shift(low, -1) : low, start, 4.1, 0.95 * drive)
      for (let i = 0; i < 8; i++) {
        const push = PUSH.includes(i / 2)
        play.spiccato(push ? low : shift(low, 1), start + i / 2, 0.45, (push ? 1 : 0.66) * drive)
        if (fast) play.spiccato(shift(low, 1), start + i / 2 + 0.25, 0.22, 0.48 * drive)
      }
      for (const beat of section === 0 ? [0] : PUSH) play.timpani('D2', start + beat, 2, (beat ? 0.6 : 0.95) * drive)
      if (bar === 0) for (const n of [low, shift(low, 1)]) play.piano(n, start, 6, 0.8 * drive)
    }
    // A roll lifts into each new stretch, and is gone when it arrives.
    if (c === 7) for (let i = 0; i < 16; i++) {
      play.snare('C4', at + 4 + i / 4, 0.2, 0.1 + 0.035 * i)
      play.timpani('D2', at + 4 + i / 4, 0.4, 0.15 + 0.045 * i)
    }
  })
  tune('horn', part.line, from, 0.95 * drive)
  if (doubled) tune('violins', part.line, from, 0.7, 1)
})

save('public/audio/ascent.mid')
