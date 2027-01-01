import type { Vec3 } from './mixer'

/** A piece of a craft, as far as its sounds go. */
export interface SoundPart {
  id: string
  /** Metres from the craft's own centre, in its own frame. */
  at: Vec3
  /** kg. */
  mass: number
  /** Thrust if this is an engine that can fire now, in any unit. */
  thrust: number
  /** How much wind it catches, in any unit. */
  drag: number
}

/** One noise of many, `after` seconds from now. */
export interface Hit {
  file: string
  at: Vec3
  after: number
  /** Playback speed: below 1 is lower and longer. */
  rate: number
  volume: number
}

const BREAKS = ['break-1', 'break-2', 'break-3']
/** Hits beyond this many blur together and only cost work. */
const MOST_HITS = 24
/** How fast a crash travels up through the craft, m/s. */
const CRUMPLE_SPEED = 40

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** Heavy parts sound low, light ones high; a one-tonne part plays as recorded. */
const pitchOf = (mass: number) => Math.min(1.8, Math.max(0.55, (Math.max(mass, 1) / 1000) ** -0.15))

function hits(parts: readonly SoundPart[], file: (i: number) => string, after: (part: SoundPart) => number, random: () => number): Hit[] {
  const loudest = [...parts].sort((a, b) => b.mass - a.mass).slice(0, MOST_HITS)
  return loudest.map((part, i) => ({
    file: file(i),
    at: part.at,
    after: after(part),
    rate: pitchOf(part.mass) * (0.94 + 0.12 * random()),
    // Together as loud as one, however many there are.
    volume: (Math.max(part.mass, 1) / Math.max(loudest[0].mass, 1)) ** 0.25 / Math.sqrt(loudest.length),
  }))
}

/** Every part breaks as the crash reaches it, lowest first, over one big boom and a rain of pieces. */
export function crash(parts: readonly SoundPart[], up: Vec3, random = Math.random): Hit[] {
  const lowest = Math.min(...parts.map((p) => dot(p.at, up)))
  const middle: Vec3 = [0, 0, 0]
  return [
    { file: 'crash', at: middle, after: 0, rate: 1, volume: 0.7 },
    ...hits(parts, (i) => BREAKS[i % BREAKS.length], (p) => (dot(p.at, up) - lowest) / CRUMPLE_SPEED + 0.08 * random(), random),
    { file: 'debris', at: middle, after: 0.6, rate: 1, volume: 0.5 },
  ]
}

/** Every dropped part lets go with its own bang, over a thump, and the craft creaks after. */
export function decouple(dropped: readonly SoundPart[], random = Math.random, bang = 'staging-bolts'): Hit[] {
  if (dropped.length === 0) return []
  return [
    ...hits(dropped, () => bang, () => 0.12 * random(), random),
    { file: 'staging-heavy', at: dropped[0].at, after: 0.02, rate: 1, volume: 0.35 },
    { file: 'hull-creak', at: [0, 0, 0], after: 0.5, rate: 1, volume: 0.5 },
  ]
}
