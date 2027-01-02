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
  /** Metres. */
  radius: number
  /** The part this one is attached to. */
  parent?: string
  /** The recording of the motor that turns it, if it steers. */
  servo?: 'servo-fin' | 'servo-engine'
}

/** One noise of many, `after` seconds from now. */
export interface Hit {
  file: string
  at: Vec3
  after: number
  /** Playback speed: below 1 is lower and longer. */
  rate: number
  volume: number
  /** Seconds after which it has died away, if sooner than the recording. */
  length?: number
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

/** A joint that lets go. */
export interface Junction {
  at: Vec3
  /** Unit vector from one side to the other. */
  axis: Vec3
  /** Metres. */
  radius: number
}

/** The joints between the parts that go and the parts that stay, each as wide as its narrower side. */
export function junctionsBetween(parts: readonly SoundPart[], dropped: ReadonlySet<string>): Junction[] {
  const byId = new Map(parts.map((p) => [p.id, p]))
  return parts.flatMap((part) => {
    const parent = part.parent === undefined ? undefined : byId.get(part.parent)
    if (!parent || dropped.has(part.id) === dropped.has(parent.id)) return []
    const along: Vec3 = [part.at[0] - parent.at[0], part.at[1] - parent.at[1], part.at[2] - parent.at[2]]
    const apart = Math.hypot(...along)
    return [{
      at: [parent.at[0] + along[0] / 2, parent.at[1] + along[1] / 2, parent.at[2] + along[2] / 2],
      axis: apart > 0 ? [along[0] / apart, along[1] / apart, along[2] / apart] : [0, 0, 1],
      radius: Math.min(part.radius, parent.radius),
    }]
  })
}

/** The radius whose staging plays as recorded, in metres. */
const USUAL_JOINT = 1.6
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x))

/** A point `turn` of the way around a joint's rim. */
function onRim({ at, axis: [x, y, z], radius }: Junction, turn: number): Vec3 {
  // Any two directions across the axis and each other will do.
  const flat = Math.hypot(x, y)
  const u: Vec3 = flat > 1e-6 ? [-y / flat, x / flat, 0] : [1, 0, 0]
  const v: Vec3 = [y * u[2] - z * u[1], z * u[0] - x * u[2], x * u[1] - y * u[0]]
  const a = radius * Math.cos(2 * Math.PI * turn)
  const b = radius * Math.sin(2 * Math.PI * turn)
  return [at[0] + a * u[0] + b * v[0], at[1] + a * u[1] + b * v[1], at[2] + a * u[2] + b * v[2]]
}

/**
 * A joint lets go: a ring of bolts fires around it. A wider one has more bolts,
 * sounds deeper and rings longer; a small one snaps like a clamp, a big one thumps.
 */
export function separate(joint: Junction, random = Math.random): Hit[] {
  const size = joint.radius / USUAL_JOINT
  const rate = clamp(size ** -0.5, 0.4, 2.2)
  const length = clamp(2.5 * size ** 0.7, 0.35, 7)
  const loud = clamp(size ** 0.4, 0.35, 1.3)
  const bolts = Math.round(clamp(4 * size, 2, 12))
  const vary = (by: number) => 1 - by + 2 * by * random()
  const snap = clamp(1.3 - size, 0, 1)
  const thump = clamp(size - 0.5, 0, 1.5)
  const bang = (file: string, volume: number, after: number): Hit => ({ file, at: joint.at, after, rate: rate * vary(0.04), volume: volume * loud, length })
  return [
    ...Array.from({ length: bolts }, (_, i): Hit => ({
      file: 'staging-bolts',
      at: onRim(joint, (i + random()) / bolts),
      // One after another round the rim, never quite evenly.
      after: 0.03 * joint.radius * random(),
      rate: rate * vary(0.08),
      volume: (loud * vary(0.2)) / Math.sqrt(bolts),
      length,
    })),
    ...(snap > 0 ? [bang('staging-clamp', 0.6 * snap, 0)] : []),
    ...(thump > 0 ? [bang('staging-heavy', 0.5 * thump, 0.02)] : []),
    { ...bang('hull-creak', 0.4, 0.2 + 0.2 * length), length: undefined },
  ]
}

/** A stage drops: its joints let go, and each dropped part rattles free after them. */
export function decouple(parts: readonly SoundPart[], dropped: ReadonlySet<string>, random = Math.random): Hit[] {
  const joints = junctionsBetween(parts, dropped)
  const rattles = hits(parts.filter((p) => dropped.has(p.id)), () => 'staging-clamp', () => 0.08 + 0.25 * random(), random)
  return [...joints.flatMap((joint) => separate(joint, random)), ...rattles.map((hit) => ({ ...hit, volume: hit.volume * 0.35, length: 0.8 }))]
}
