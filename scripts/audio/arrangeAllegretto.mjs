// Writes the Allegretto of Beethoven's Seventh for the instruments we have: notes
// from Mutopia, given the loudness that the notes alone lack.
//   node scripts/audio/arrangeAllegretto.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import midi from '@tonejs/midi'

/** By track of the source: who plays it, moved by how many octaves (some are written away from where they sound), how loud. */
const PARTS = [
  ['flute', 0, 0.6], // flutes
  ['clarinet', 0, 0.6], // oboes
  ['clarinet', -1, 0.9], // clarinets
  ['clarinet', 0, 0.7], // bassoons
  ['horn', -1, 0.75],
  ['horn', -1, 0.6], // trumpets
  ['timpani', 0, 0.9],
  ['violins', 0, 1],
  ['violins', 0, 0.9], // second violins
  ['cellos', 0, 0.95], // violas
  ['cellos', 0, 1],
  ['bass', -1, 0.9],
]
/** The long tune over the march, handed up through the strings: [first bar, last bar, tracks]. */
const TUNE = [[27, 50, [9, 10]], [51, 74, [8]], [75, 98, [7]]]
/** [bar, loudness], with smooth change between. */
const SHAPE = [
  [1, 0.6], [2.5, 0.3], [3, 0.4], [26, 0.34], [27, 0.36], [50, 0.38], [51, 0.42], [58, 0.46], [66, 0.56], [74, 0.72], [75, 0.86], [90, 0.84],
  [94, 0.66], [99, 0.44], [102, 0.44], [117, 0.48], [130, 0.46], [139, 0.54], [144, 0.66], [149, 0.7], [150, 0.5], [152, 0.42], [172, 0.42],
  [183, 0.34], [200, 0.38], [209, 0.5], [213, 0.68], [214, 0.88], [221, 0.84], [224, 0.5], [225, 0.44], [240, 0.5], [244, 0.7], [247, 0.44],
  [255, 0.38], [270, 0.36], [273, 0.4], [275, 0.6], [277, 0.4], [279, 0.2],
]
const BPM = 72

const source = new midi.Midi(readFileSync('scripts/audio/beethoven-7-allegretto-mutopia-595.mid'))
const { ppq } = source.header
const BAR = 2 * ppq
const loudAt = (ticks) => {
  const bar = 1 + ticks / BAR
  const i = Math.max(0, SHAPE.findLastIndex(([start]) => start <= bar))
  const [start, loud] = SHAPE[i]
  const [end, next] = SHAPE[i + 1] ?? [start + 1, loud]
  return loud + (next - loud) * Math.min(1, (bar - start) / (end - start))
}

const out = new midi.Midi()
out.header.fromJSON({ name: 'Symphony No. 7, Allegretto', ppq, tempos: [{ ticks: 0, bpm: BPM }], timeSignatures: [{ ticks: 0, timeSignature: [2, 4] }], keySignatures: [], meta: [] })
const tracks = new Map([...new Set(PARTS.map(([voice]) => voice))].map((voice, channel) => [voice, Object.assign(out.addTrack(), { name: voice, channel })]))
source.tracks.filter((t) => t.notes.length).forEach(({ notes }, part) => {
  const [voice, octaves, share] = PARTS[part]
  for (const n of notes) {
    const bar = 1 + Math.floor(n.ticks / BAR)
    const leads = TUNE.some(([first, last, parts]) => bar >= first && bar <= last && parts.includes(part))
    tracks.get(voice).addNote({ midi: n.midi + 12 * octaves - (voice === 'timpani' && n.midi > 49 ? 12 : 0), // the high drum is above our recordings
      ticks: n.ticks, durationTicks: n.durationTicks, velocity: Math.min(1, loudAt(n.ticks) * share * (leads ? 1.3 : 1)) })
  }
})
writeFileSync('public/audio/allegretto.mid', out.toArray())
console.log(`${out.duration.toFixed(1)} s, ${Math.round(out.durationTicks / BAR)} bars, ${[...tracks.values()].map((t) => `${t.name} ${t.notes.length} (${Math.min(...t.notes.map((n) => n.midi))}-${Math.max(...t.notes.map((n) => n.midi))})`).join(', ')}`)
