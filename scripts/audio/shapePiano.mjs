// Writes the classical pieces: notes from Mutopia, given the loudness, breath
// and pedal that the notes alone lack.
//   node scripts/audio/shapePiano.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import midi from '@tonejs/midi'

/**
 * @param shape [bar, beats a minute, loudness], with smooth change between
 * @param order source bars in the order played, as [first, last]
 * @param pickup beats before the first full bar
 * @param pedalEvery beats between changes of pedal; left out, it changes with the bass
 * @param weigh how much a note stands out, given those sounding with it, lowest first
 */
function perform({ name, from, to, beats, order, shape, weigh, accompany, pickup = 0, pedalEvery }) {
  const source = new midi.Midi(readFileSync(`scripts/audio/${from}`))
  const { ppq } = source.header
  const BAR = beats * ppq
  const THIRD = BAR / 3
  const lead = pickup && BAR - pickup * ppq
  const played = order.flatMap(([first, last]) => Array.from({ length: last - first + 1 }, (_, i) => first + i))
  const BARS = played.length

  const shapeAt = (ticks) => {
    const bar = 1 + ticks / BAR
    const i = Math.max(0, shape.findLastIndex(([start]) => start <= bar))
    const [start, tempo, loud] = shape[i]
    const [end, nextTempo, nextLoud] = shape[i + 1] ?? [start + 1, tempo, loud]
    const t = (bar - start) / (end - start)
    return { tempo: tempo + (nextTempo - tempo) * t, loud: loud + (nextLoud - loud) * t }
  }

  const out = new midi.Midi()
  const { timeSignatures } = source.header.toJSON()
  out.header.fromJSON({ ...source.header.toJSON(), name, timeSignatures: timeSignatures.slice(0, 1), keySignatures: [], tempos: Array.from({ length: BARS * 3 }, (_, i) => ({ ticks: i * THIRD, bpm: shapeAt(i * THIRD).tempo })) })
  const piano = out.addTrack()
  piano.name = 'piano'

  const all = source.tracks.flatMap((track, hand) => track.notes.map((n) => ({ hand, midi: n.midi, ticks: n.ticks + lead, long: n.durationTicks })))
  const notes = played.flatMap((bar, i) => all.filter((n) => Math.floor(n.ticks / BAR) === bar - 1).map((n) => ({ ...n, ticks: n.ticks + (i + 1 - bar) * BAR })))
  const together = Map.groupBy(notes, (n) => n.ticks)
  // The pedal changes with the bass: on any third of a bar where a low note sounds anew.
  const pedals = pedalEvery
    ? Array.from({ length: (BARS * beats) / pedalEvery + 1 }, (_, i) => i * pedalEvery * ppq)
    : [...new Set([...notes.filter((n) => n.midi < 58 && n.ticks % THIRD === 0 && (beats !== 3 || n.ticks % BAR === 0)).map((n) => n.ticks), ...Array.from({ length: BARS + 1 }, (_, i) => i * BAR)])].sort((a, b) => a - b)

  for (const [ticks, chord] of [...together].sort(([a], [b]) => a - b)) {
    const { loud, tempo } = shapeAt(ticks)
    chord.sort((a, b) => a.midi - b.midi)
    const second = ppq * (tempo / 60)
    chord.forEach((n, i) => {
      const pedalUp = pedals.find((p) => p > ticks) ?? BARS * BAR
      // Striking a string again ends its last note; without this, repeated chords would pile up.
      const again = pedalEvery && notes.find((m) => m.midi === n.midi && m.ticks > ticks)?.ticks
      piano.addNote({
        midi: n.midi,
        // Big chords open from the bottom, as hands do.
        ticks: Math.round(ticks + (chord.length > 3 ? i * 0.012 * second : 0)),
        durationTicks: Math.min(Math.max(n.long, pedalUp - ticks), (again || BARS * BAR) - ticks),
        velocity: Math.min(1, loud * weigh(n, chord, ppq) * (ticks % BAR === 0 ? 1.05 : 1)),
      })
    })
  }
  accompany?.({ out, notes, BAR, shapeAt })
  writeFileSync(`public/audio/${to}`, out.toArray())
  console.log(`${name}: ${out.duration.toFixed(1)} s, ${BARS} bars, ${out.tracks.map((t) => `${t.name} ${t.notes.length}`).join(', ')}`)
}

perform({
  name: 'Clair de lune',
  from: 'clair-de-lune-mutopia-1778.mid',
  to: 'clair-de-lune.mid',
  beats: 4.5,
  // Bar 51 brings back the opening, so starting over from there goes on as Debussy does.
  order: [[1, 50]],
  shape: [
    [1, 58, 0.34], [3, 62, 0.38], [7, 60, 0.36], [8.7, 48, 0.3], [9, 60, 0.34], [12, 63, 0.4], [14.6, 50, 0.32],
    [15, 58, 0.36], [18, 62, 0.42], [19, 66, 0.44], [22, 74, 0.56], [24.5, 76, 0.66], [25, 68, 0.62], [26.9, 44, 0.3],
    [27, 70, 0.34], [30, 74, 0.38], [35, 76, 0.44], [37, 80, 0.5], [40.5, 82, 0.66], [41, 76, 0.64], [42.8, 58, 0.4],
    [43, 62, 0.34], [46, 62, 0.34], [48, 58, 0.32], [50, 50, 0.28], [51, 40, 0.24],
  ],
  // The tune is the highest note, unless that is only part of a running figure.
  weigh: (n, chord, ppq) => (n.long <= ppq / 4 ? 0.72 : n === chord.at(-1) ? 1.25 : n === chord[0] && n.midi < 50 ? 1 : 0.8),
})

perform({
  name: 'Gymnopédie No. 1',
  from: 'gymnopedie-1-mutopia-37.mid',
  to: 'gymnopedie-1.mid',
  beats: 3,
  // The file has both endings one after the other: 32 to 39 first, 40 to 47 the second time.
  order: [[1, 39], [1, 31], [40, 47]],
  shape: [
    [1, 66, 0.34], [5, 70, 0.4], [9, 70, 0.36], [13, 71, 0.42], [18, 70, 0.44], [22, 72, 0.44], [28, 73, 0.52], [31, 70, 0.42],
    [32, 69, 0.42], [36, 70, 0.4], [38.5, 60, 0.32], [40, 66, 0.32], [44, 70, 0.4], [52, 71, 0.42], [57, 70, 0.44], [61, 72, 0.46],
    [67, 74, 0.56], [70, 70, 0.44], [71, 68, 0.42], [75, 66, 0.38], [77, 58, 0.3], [78, 48, 0.26], [79, 44, 0.24],
  ],
  // The rocking chords on the second beat stay under the tune.
  weigh: (n, chord, ppq) => (n.ticks % (3 * ppq) === ppq && n.long === 2 * ppq ? 0.62 : n === chord.at(-1) ? 1.3 : 0.85),
  // The second time, low strings and organ warm it from beneath.
  accompany: ({ out, notes, BAR, shapeAt }) => {
    const [organ, cellos] = ['organ', 'cellos'].map((name, i) => Object.assign(out.addTrack(), { name, channel: i + 1 }))
    for (let bar = 39; bar < 78; bar++) {
      const inBar = notes.filter((n) => Math.floor(n.ticks / BAR) === bar).sort((a, b) => a.midi - b.midi)
      const { loud } = shapeAt(bar * BAR)
      organ.addNote({ midi: inBar[0].midi, ticks: bar * BAR, durationTicks: BAR, velocity: loud * 0.9 })
      const inner = inBar.filter((n) => n.midi >= 50 && n.midi < 65).slice(0, 2)
      for (const n of inner) cellos.addNote({ midi: n.midi, ticks: bar * BAR, durationTicks: BAR, velocity: loud * 0.6 })
    }
  },
})

perform({
  name: 'Prelude in C, BWV 846',
  from: 'bach-prelude-1-mutopia-5.mid',
  to: 'bach-prelude-1.mid',
  beats: 4,
  order: [[1, 35]],
  pedalEvery: 4,
  shape: [
    [1, 62, 0.32], [3, 67, 0.34], [5, 69, 0.4], [7, 69, 0.38], [11, 66, 0.34], [12, 69, 0.38], [15, 70, 0.42], [19, 64, 0.34],
    [20, 68, 0.38], [22, 70, 0.46], [24, 71, 0.48], [28, 72, 0.56], [30, 71, 0.56], [32, 66, 0.46], [33, 62, 0.4], [34, 54, 0.34],
    [34.7, 42, 0.28], [35, 40, 0.3], [36, 40, 0.26],
  ],
  // An even ripple: the bass holds it up and the top of each figure glints.
  weigh: (n) => (n.hand === 1 ? 1 : n.midi > 71 ? 0.95 : 0.8),
})

perform({
  name: 'Prelude in E minor, Op. 28 No. 4',
  from: 'chopin-prelude-4-mutopia-921.mid',
  to: 'chopin-prelude-4.mid',
  beats: 4,
  pickup: 1,
  order: [[1, 26]],
  pedalEvery: 2,
  shape: [
    // The bar before the first note is hurried through.
    [1, 600, 0.3], [1.6, 600, 0.3], [1.65, 44, 0.32], [2, 52, 0.34], [6, 54, 0.36], [10, 53, 0.33], [12, 50, 0.32], [13, 44, 0.36],
    [14, 52, 0.36], [16, 56, 0.44], [17, 62, 0.56], [18.5, 64, 0.66], [20, 54, 0.44], [22, 50, 0.32], [23.5, 42, 0.26], [24, 38, 0.24],
    [25, 38, 0.22], [26, 34, 0.2], [27, 34, 0.18],
  ],
  // The sinking chords stay far below the tune.
  weigh: (n) => (n.hand === 0 ? 1.4 : n.long > 384 ? 1 : 0.62),
})
