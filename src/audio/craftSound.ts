import { Quaternion, Vector3 } from 'three'
import type { Hit, SoundPart } from './breakup'
import { engineMix, heard, insideCone, throughHull, transonicShake } from './hearing'
import { PlacedSound, type Mixer, type Vec3 } from './mixer'

export const DEFAULT_ENGINE = 'engine-near-artemis'
export const DEFAULT_AIR = 'air-vent'
/** Beyond this distance the recording made 20 km from a launch takes over, in metres. */
const FAR = 6000
/** Engines and windy parts beyond this many add nothing the ear can pick out. */
const MOST_PLACES = 9
/** Distances up to which engines, rushing air and hits keep their full loudness, in metres. A rocket is deafening well beyond the pad. */
const ENGINE_REACH = 300
const AIR_REACH = 60
const HIT_REACH = 120
const SERVO_REACH = 60
/** Servos turning flat out: clear over a throttled engine, a hint under a full one. */
const SERVO_LOUDNESS: Record<string, number> = { 'servo-fin': 1.5, 'servo-engine': 0.7 }
/** Played the moment they are needed, so fetched ahead. */
export const HITS = ['staging-bolts', 'staging-clamp', 'staging-heavy', 'hull-creak', 'touchdown', 'crash', 'debris', 'break-1', 'break-2', 'break-3', 'sonic-boom']
/** Air thinner than this carries no boom worth hearing. */
const THINNEST_BOOM = 0.01

export interface CraftState {
  /** Engine output, 0–1. */
  power: number
  /** Density of the air between craft and ears, as a fraction of that at the ground. */
  air: number
  /** Loudness of the air rushing past, 0–1. */
  rush: number
  /** The ears travel with the craft, and hear it through its hull too. */
  carried: boolean
  mach?: number
  /** Unit vector of its way through the air. */
  heading?: Vec3
  /** How hard the air pushes it aside, 0–1. */
  strain?: number
  /** How fast the servo of each part turns, 0–1, by part. */
  turning?: ReadonlyMap<string, number>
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
  id: string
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
  private servos: Emitter[] = []
  private readonly hits = new Set<{ at: Vec3; panner: PannerNode }>()
  private centre = new Vector3()
  private readonly turn = new Quaternion()
  private ears: Vec3 = [0, 0, 0]
  private air = 1
  private mach = 0
  private heading: Vec3 = [0, 0, 0]
  private readonly shake: ReturnType<Mixer['loop']>
  /** Whether the next pass through the sound barrier is heard; not if first met when already past it. */
  private boomReady = false
  private strained = false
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
    // Metal rings: two soft peaks, high enough for small speakers to play.
    this.rumble = through(420)
    const ring = [190, 380].map((frequency) => {
      const peak = context.createBiquadFilter()
      peak.type = 'peaking'
      peak.frequency.value = frequency
      peak.Q.value = 2
      peak.gain.value = 7
      return peak
    })
    this.rumble.disconnect()
    this.rumble.connect(ring[0]).connect(ring[1]).connect(this.hull)
    this.knock = through(700)
    this.shake = mixer.loop(buffers.get('buffet')!, mixer.effects)
  }

  static async load(mixer: Mixer, { engines = [DEFAULT_ENGINE], airs = [DEFAULT_AIR], longestDelay = 1 }: Options = {}): Promise<CraftSound> {
    const names = [...engines, 'engine-body', 'engine-deep', 'engine-far', ...airs, 'buffet', 'servo-fin', 'servo-engine', ...HITS]
    const buffers = await Promise.all(names.map(async (name) => [name, await mixer.load(name)] as const))
    return new CraftSound(mixer, new Map(buffers), engines, airs, longestDelay)
  }

  /** Call when the craft gains or loses parts, or other engines take over. */
  setParts(parts: readonly SoundPart[]) {
    for (const old of [...this.engines, ...this.airs, ...this.servos]) this.retire(old)
    this.engines = loudest(parts, (p) => p.thrust).map(({ part, share }, i) => this.emitter(part, share, i, this.engineFiles, ENGINE_REACH, this.longestDelay))
    for (const { loops } of this.engines) for (const name of ['engine-deep', 'engine-body']) loops.get(name)!.gain.connect(this.rumble)
    this.airs = loudest(parts, (p) => p.drag).map(({ part, share }, i) => this.emitter(part, share, i, this.airFiles, AIR_REACH, 1))
    this.servos = loudest(parts, (p) => (p.servo ? 1 : 0)).map(({ part, share }, i) => this.emitter(part, share, i, [part.servo!], SERVO_REACH, 1))
    for (const { loops } of [...this.airs, ...this.servos]) for (const { gain } of loops.values()) gain.connect(this.knock)
  }

  /** Call every frame, with places in metres. */
  update(craft: CraftState, at: { centre: Vec3; turn: Quaternion; ears: Vec3 }, dt: number) {
    const { power, air, rush, carried, mach = 0, heading = [0, 0, 0], strain = 0, turning, hull = 0.5, engine = DEFAULT_ENGINE, airSound = DEFAULT_AIR } = craft
    this.centre.set(...at.centre)
    this.turn.copy(at.turn)
    this.ears = at.ears
    this.air = air
    this.carried = carried
    this.mach = mach
    this.heading = heading
    const { deep, body, near } = engineMix(power)
    for (const emitter of this.engines) {
      const away = this.move(emitter, air, dt)
      const t = Math.min(1, Math.max(0, away / FAR - 0.5))
      const far = t * t * (3 - 2 * t)
      const levels: Record<string, number> = { 'engine-deep': deep, 'engine-body': body * (1 - far), 'engine-far': body * far, [engine]: near * (1 - far) }
      for (const [name, { gain, source }] of emitter.loops) {
        this.mixer.glide(gain.gain, (levels[name] ?? 0) * emitter.share, 0.08)
        this.mixer.glide(source.playbackRate, emitter.pitch * (name === 'engine-far' ? 1 : 0.85 + 0.15 * power), 0.2)
      }
    }
    for (const emitter of this.airs) {
      // The pressure that makes the rush already counts how thin the air is.
      this.move(emitter, 1, dt)
      for (const [name, { gain }] of emitter.loops) this.mixer.glide(gain.gain, name === airSound ? rush * (1 + strain) * emitter.share : 0, 0.08)
    }
    for (const emitter of this.servos) {
      this.move(emitter, air, dt)
      const speed = turning?.get(emitter.id) ?? 0
      for (const [name, { gain, source }] of emitter.loops) {
        this.mixer.glide(gain.gain, SERVO_LOUDNESS[name] * Math.sqrt(speed) * emitter.share, 0.03)
        // A motor sings higher the faster it runs.
        this.mixer.glide(source.playbackRate, emitter.pitch * (0.7 + 0.4 * speed), 0.05)
      }
    }
    for (const hit of this.hits) this.aim(hit)
    const outside = heard(0, air).gain * this.reaching(this.centre)
    const distance = this.centre.distanceTo(new Vector3(...at.ears))
    this.mixer.glide(this.hull.gain, carried ? hull * throughHull(outside, distance) : 0, 0.3)
    // Thin air cannot shake a craft, however fast it goes.
    const shaking = Math.max(transonicShake(mach), strain) * Math.min(1, rush * 3)
    this.mixer.glide(this.shake.gain.gain, carried ? shaking : 0, 0.1)
    this.breakBarrier()
    const strained = strain * Math.min(1, rush * 3) > (this.strained ? 0.2 : 0.5)
    if (strained && !this.strained) this.strike([{ file: 'hull-creak', at: [0, 0, 0], after: 0, rate: 1, volume: 0.7 }])
    this.strained = strained
  }

  /** One boom as the barrier is passed: aboard by speed, and for a bystander as the cone sweeps over. */
  private breakBarrier() {
    const reached = this.mach > 1 && (this.carried || this.reaching(this.centre) > 0.5)
    const clear = this.carried ? this.mach < 0.95 : !reached
    if (reached && this.boomReady) {
      this.boomReady = false
      if (this.air > THINNEST_BOOM) this.boom()
    } else if (clear) this.boomReady = true
  }

  /** From no direction: a shock wave washes over everything at once. */
  private boom() {
    this.mixer.once(this.buffers.get('sonic-boom')!, this.mixer.effects, heard(0, this.air).gain)
  }

  /** How much of what sounds here gets to the ears, 0–1. */
  private reaching(place: Vector3) {
    const [x, y, z] = this.ears
    return insideCone([x - place.x, y - place.y, z - place.z], this.heading, this.mach)
  }

  /** Plays many noises, each from its own part. */
  strike(hits: readonly Hit[]) {
    const { context, effects } = this.mixer
    for (const { file, at, after, rate, volume, length } of hits) {
      const buffer = this.buffers.get(file)
      if (!buffer) continue
      const place = this.place(at)
      const { gain, cutoff, delay } = heard(place.distanceTo(new Vector3(...this.ears)), this.air)
      const source = context.createBufferSource()
      source.buffer = buffer
      source.playbackRate.value = rate
      const level = context.createGain()
      level.gain.value = volume
      const open = context.createGain()
      open.gain.value = gain * this.reaching(place)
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
      const start = context.currentTime + after + (this.carried ? 0 : delay)
      source.start(start)
      if (length !== undefined) {
        level.gain.setTargetAtTime(0, start + length * 0.25, length * 0.2)
        source.stop(start + length * 1.25)
      }
    }
  }

  remove() {
    this.setParts([])
    this.shake.stop()
    this.hull.disconnect()
    for (const { panner } of this.hits) panner.disconnect()
  }

  private place(at: Vec3) {
    return new Vector3(...at).applyQuaternion(this.turn).add(this.centre)
  }

  private aim({ at, panner }: { at: Vec3; panner: PannerNode }, now = false) {
    const { x, y, z } = this.place(at)
    const params = [panner.positionX, panner.positionY, panner.positionZ]
    ;[x, y, z].forEach((value, i) => (now ? (params[i].value = value) : this.mixer.glide(params[i], value)))
  }

  private move({ at, sound }: Emitter, air: number, dt: number) {
    const place = this.place(at)
    sound.falloff = this.falloff
    sound.reaching = this.reaching(place)
    sound.update(place.toArray(), this.ears, air, dt, this.carried)
    return place.distanceTo(new Vector3(...this.ears))
  }

  private emitter(part: SoundPart, share: number, i: number, files: readonly string[], reach: number, longestDelay: number): Emitter {
    const sound = new PlacedSound(this.mixer, reach, longestDelay)
    // Each starts elsewhere in the recording: copies in step would sound like one, only louder.
    const loops = new Map(files.map((name) => [name, this.mixer.loop(this.buffers.get(name)!, sound.input, i * 3.7)]))
    return { id: part.id, at: part.at, share, pitch: 1 + 0.012 * (((i * 2) % 5) - (i > 0 ? 2 : 0)), sound, loops }
  }

  private retire({ sound, loops }: Emitter) {
    for (const { gain } of loops.values()) this.mixer.glide(gain.gain, 0, 0.05)
    setTimeout(() => {
      for (const loop of loops.values()) loop.stop()
      sound.remove()
    }, 400)
  }
}
