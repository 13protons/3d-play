import { Quaternion, Vector3 } from 'three'
import type { Hit, SoundPart } from './breakup'
import { engineMix, heard } from './hearing'
import { PlacedSound, type Mixer, type Vec3 } from './mixer'

export const DEFAULT_ENGINE = 'engine-near-artemis'
export const DEFAULT_AIR = 'air-vent'
/** Beyond this distance the recording made 20 km from a launch takes over, in metres. */
const FAR = 6000
/** Engines and windy parts beyond this many add nothing the ear can pick out. */
const MOST_PLACES = 9
/** Distance at which a hit plays at its own level, in metres. */
const HIT_REACH = 40
/** Played the moment they are needed, so fetched ahead. */
const HITS = ['staging-bolts', 'staging-heavy', 'hull-creak', 'touchdown', 'crash', 'debris', 'break-1', 'break-2', 'break-3']

export interface CraftState {
  /** Engine output, 0–1. */
  power: number
  /** Density of the air between craft and ears, as a fraction of that at the ground. */
  air: number
  /** Loudness of the air rushing past, 0–1. */
  rush: number
  /** The ears travel with the craft, and hear it through its hull too. */
  carried: boolean
  hull?: number
  engine?: string
  airSound?: string
}

interface Options {
  engines?: readonly string[]
  airs?: readonly string[]
  /** Longest time the engines may take to be heard, in seconds. Each second costs memory. */
  longestDelay?: number
}

/** A part that sounds all the time. */
interface Emitter {
  at: Vec3
  /** Its part of the whole craft's loudness. */
  share: number
  /** No two engines run quite alike. */
  pitch: number
  sound: PlacedSound
  loops: Map<string, ReturnType<Mixer['loop']>>
}

/** The parts with most of something, and what share of the loudness each has. */
function loudest(parts: readonly SoundPart[], of: (part: SoundPart) => number) {
  const most = parts.filter((p) => of(p) > 0).sort((a, b) => of(b) - of(a)).slice(0, MOST_PLACES)
  const total = most.reduce((sum, p) => sum + of(p), 0)
  // Unrelated sounds add up by power, so shares do too.
  return most.map((part) => ({ part, share: Math.sqrt(of(part) / total) }))
}

/** A craft heard part by part: each engine, the air over its parts, and what breaks or lets go. */
export class CraftSound {
  falloff = 1
  private readonly mixer: Mixer
  private readonly buffers: Map<string, AudioBuffer>
  private readonly engineFiles: readonly string[]
  private readonly airFiles: readonly string[]
  private readonly longestDelay: number
  /** What reaches the cabin through the metal: no direction, no delay. */
  private readonly hull: GainNode
  private readonly rumble: BiquadFilterNode
  private readonly knock: BiquadFilterNode
  private engines: Emitter[] = []
  private airs: Emitter[] = []
  private readonly hits = new Set<{ at: Vec3; panner: PannerNode }>()
  private centre = new Vector3()
  private readonly turn = new Quaternion()
  private ears: Vec3 = [0, 0, 0]
  private air = 1
  private carried = false

  private constructor(mixer: Mixer, buffers: Map<string, AudioBuffer>, engines: readonly string[], airs: readonly string[], longestDelay: number) {
    this.mixer = mixer
    this.buffers = buffers
    this.engineFiles = [...engines, 'engine-body', 'engine-deep', 'engine-far']
    this.airFiles = airs
    this.longestDelay = longestDelay
    const { context } = mixer
    this.hull = context.createGain()
    this.hull.gain.value = 0
    this.hull.connect(mixer.effects)
    const through = (frequency: number) => {
      const metal = context.createBiquadFilter()
      metal.type = 'lowpass'
      metal.frequency.value = frequency
      metal.connect(this.hull)
      return metal
    }
    this.rumble = through(160)
    this.knock = through(700)
  }

  static async load(mixer: Mixer, { engines = [DEFAULT_ENGINE], airs = [DEFAULT_AIR], longestDelay = 1 }: Options = {}): Promise<CraftSound> {
    const names = [...engines, 'engine-body', 'engine-deep', 'engine-far', ...airs, ...HITS]
    const buffers = await Promise.all(names.map(async (name) => [name, await mixer.load(name)] as const))
    return new CraftSound(mixer, new Map(buffers), engines, airs, longestDelay)
  }

  /** Call when the craft gains or loses parts, or other engines take over. */
  setParts(parts: readonly SoundPart[]) {
    for (const old of [...this.engines, ...this.airs]) this.retire(old)
    this.engines = loudest(parts, (p) => p.thrust).map(({ part, share }, i) => this.emitter(part, share, i, this.engineFiles, 60, this.longestDelay))
    for (const { loops } of this.engines) for (const name of ['engine-deep', 'engine-body']) loops.get(name)!.gain.connect(this.rumble)
    this.airs = loudest(parts, (p) => p.drag).map(({ part, share }, i) => this.emitter(part, share, i, this.airFiles, 60, 1))
  }

  /** Call every frame, with places in metres. */
  update(craft: CraftState, at: { centre: Vec3; turn: Quaternion; ears: Vec3 }, dt: number) {
    const { power, air, rush, carried, hull = 0.5, engine = DEFAULT_ENGINE, airSound = DEFAULT_AIR } = craft
    this.centre.set(...at.centre)
    this.turn.copy(at.turn)
    this.ears = at.ears
    this.air = air
    this.carried = carried
    const { deep, body, near } = engineMix(power)
    for (const emitter of this.engines) {
      const away = this.move(emitter, dt)
      const t = Math.min(1, Math.max(0, away / FAR - 0.5))
      const far = t * t * (3 - 2 * t)
      const levels: Record<string, number> = { 'engine-deep': deep, 'engine-body': body * (1 - far), 'engine-far': body * far, [engine]: near * (1 - far) }
      for (const [name, { gain, source }] of emitter.loops) {
        this.mixer.glide(gain.gain, (levels[name] ?? 0) * emitter.share, 0.08)
        this.mixer.glide(source.playbackRate, emitter.pitch * (name === 'engine-far' ? 1 : 0.85 + 0.15 * power), 0.2)
      }
    }
    for (const emitter of this.airs) {
      this.move(emitter, dt)
      for (const [name, { gain }] of emitter.loops) this.mixer.glide(gain.gain, name === airSound ? rush * emitter.share : 0, 0.08)
    }
    for (const hit of this.hits) this.aim(hit)
    // Watching from far off, you are hardly aboard.
    const away = this.centre.distanceTo(new Vector3(...at.ears))
    this.mixer.glide(this.hull.gain, carried ? (hull * 100) / Math.max(100, away) : 0, 0.1)
  }

  /** Plays many noises, each from its own part. */
  strike(hits: readonly Hit[]) {
    const { context, effects } = this.mixer
    for (const { file, at, after, rate, volume } of hits) {
      const buffer = this.buffers.get(file)
      if (!buffer) continue
      const { gain, cutoff, delay } = heard(this.place(at).distanceTo(new Vector3(...this.ears)), this.air)
      const source = context.createBufferSource()
      source.buffer = buffer
      source.playbackRate.value = rate
      const level = context.createGain()
      level.gain.value = volume
      const open = context.createGain()
      open.gain.value = gain
      const dull = context.createBiquadFilter()
      dull.type = 'lowpass'
      dull.frequency.value = cutoff
      const panner = context.createPanner()
      panner.panningModel = 'HRTF'
      panner.distanceModel = 'inverse'
      panner.refDistance = HIT_REACH
      panner.rolloffFactor = this.falloff
      source.connect(level)
      level.connect(open).connect(dull).connect(panner).connect(effects)
      // In space this is the only way a stage is heard to go.
      level.connect(this.knock)
      const hit = { at, panner }
      this.hits.add(hit)
      this.aim(hit, true)
      source.onended = () => {
        this.hits.delete(hit)
        level.disconnect()
        panner.disconnect()
      }
      source.start(context.currentTime + after + (this.carried ? 0 : delay))
    }
  }

  private place(at: Vec3) {
    return new Vector3(...at).applyQuaternion(this.turn).add(this.centre)
  }

  private aim({ at, panner }: { at: Vec3; panner: PannerNode }, now = false) {
    const { x, y, z } = this.place(at)
    const params = [panner.positionX, panner.positionY, panner.positionZ]
    ;[x, y, z].forEach((value, i) => (now ? (params[i].value = value) : this.mixer.glide(params[i], value)))
  }

  private move({ at, sound }: Emitter, dt: number) {
    const place = this.place(at)
    sound.falloff = this.falloff
    sound.update(place.toArray(), this.ears, this.air, dt, this.carried)
    return place.distanceTo(new Vector3(...this.ears))
  }

  private emitter(part: SoundPart, share: number, i: number, files: readonly string[], reach: number, longestDelay: number): Emitter {
    const sound = new PlacedSound(this.mixer, reach, longestDelay)
    // Each starts elsewhere in the recording: copies in step would sound like one, only louder.
    const loops = new Map(files.map((name) => [name, this.mixer.loop(this.buffers.get(name)!, sound.input, i * 3.7)]))
    return { at: part.at, share, pitch: 1 + 0.012 * (((i * 2) % 5) - (i > 0 ? 2 : 0)), sound, loops }
  }

  private retire({ sound, loops }: Emitter) {
    for (const { gain } of loops.values()) this.mixer.glide(gain.gain, 0, 0.05)
    setTimeout(() => {
      for (const loop of loops.values()) loop.stop()
      sound.remove()
    }, 400)
  }
}
