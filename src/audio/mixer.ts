import { heard, nextDelay, type Vec3 } from './hearing'

export type { Vec3 }

/** Longest time a sound may take to arrive unless told otherwise, in seconds (about 20 km). */
const LONGEST_DELAY = 60
/** A delay this far out is a cut to another view, not motion. */
const CUT = 0.5
/** Seconds of run-on at each end of a loop's file; see write_loop in scripts/audio/build.py. */
const LOOP_MARGIN = 0.25
/** Seconds over which settings glide, so no change clicks. */
const GLIDE = 0.03

const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** Holds the audio context, the volume controls and the loaded recordings. */
export class Mixer {
  readonly context = new AudioContext()
  readonly effects = this.context.createGain()
  readonly music = this.context.createGain()
  /** Where players connect. Fades a whole piece in and out. */
  readonly tune = this.context.createGain()
  /** The music as a whole, raised when there is a roar to be heard over. */
  private readonly swell = this.context.createGain()
  private readonly output = this.context.createGain()
  /** Dips the middle of the effects, where tunes live, so a roar and music can share the air. */
  private readonly room = this.context.createBiquadFilter()
  private readonly files = new Map<string, Promise<AudioBuffer>>()

  constructor() {
    // Keeps a launch at close range from clipping over the music.
    const limiter = this.context.createDynamicsCompressor()
    limiter.threshold.value = -6
    limiter.knee.value = 3
    limiter.ratio.value = 20
    limiter.attack.value = 0.002
    limiter.release.value = 0.2
    this.room.type = 'peaking'
    this.room.frequency.value = 350
    this.room.Q.value = 0.5
    this.effects.connect(this.room).connect(this.output)
    this.tune.connect(this.swell).connect(this.music).connect(this.output)
    this.output.connect(limiter).connect(this.context.destination)
  }

  load(name: string): Promise<AudioBuffer> {
    let file = this.files.get(name)
    if (!file) {
      file = fetch(`/audio/${name}.ogg`).then(async (response) => {
        if (!response.ok) throw new Error(`${name}: ${response.status}`)
        return this.context.decodeAudioData(await response.arrayBuffer())
      })
      file.catch(() => this.files.delete(name))
      this.files.set(name, file)
    }
    return file
  }

  /**
   * Music rises above a roar, and the roar makes room for it.
   * @param roar engine power, 0–1
   */
  blend(roar: number, playing: boolean) {
    this.glide(this.swell.gain, 1 + 1.2 * roar, 0.8)
    this.glide(this.room.gain, playing ? -8 * roar : 0, 0.8)
  }

  glide(param: AudioParam, value: number, seconds = GLIDE) {
    param.setTargetAtTime(value, this.context.currentTime, seconds)
  }

  /** Where the ears are. `forward` and `up` are unit vectors. */
  listen(at: Vec3, forward: Vec3, up: Vec3) {
    const ears = this.context.listener
    // Firefox was late to offer these as parameters.
    if (!ears.positionX) {
      ears.setPosition(...at)
      ears.setOrientation(...forward, ...up)
      return
    }
    const now = this.context.currentTime
    const values = [...at, ...forward, ...up]
    const params = [
      ears.positionX, ears.positionY, ears.positionZ,
      ears.forwardX, ears.forwardY, ears.forwardZ,
      ears.upX, ears.upY, ears.upZ,
    ]
    params.forEach((param, i) => param.setTargetAtTime(values[i], now, GLIDE))
  }

  /**
   * A recording that repeats without a seam, silent until its gain is raised.
   * @param offset seconds to start in; goes round if the recording is shorter
   */
  loop(buffer: AudioBuffer, into: AudioNode, offset = 0): { gain: GainNode; source: AudioBufferSourceNode; stop: () => void } {
    const gain = this.context.createGain()
    gain.gain.value = 0
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.loop = true
    source.loopStart = LOOP_MARGIN
    source.loopEnd = buffer.duration - LOOP_MARGIN
    source.connect(gain).connect(into)
    source.start(0, LOOP_MARGIN + (offset % (buffer.duration - 2 * LOOP_MARGIN)))
    return {
      gain,
      source,
      stop: () => {
        source.stop()
        gain.disconnect()
      },
    }
  }

  once(buffer: AudioBuffer, into: AudioNode, volume = 1, rate = 1) {
    const gain = this.context.createGain()
    gain.gain.value = volume
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = rate
    source.connect(gain).connect(into)
    source.onended = () => gain.disconnect()
    source.start()
  }
}

/** A point in the world that sounds come from. Connect recordings to `input`. */
export class PlacedSound {
  readonly input: GainNode
  /** Share of the sound that gets to the ears at all, 0–1. */
  reaching = 1
  private readonly filter: BiquadFilterNode
  private readonly lag: DelayNode
  private readonly air: GainNode
  private readonly panner: PannerNode
  private readonly mixer: Mixer
  private readonly longestDelay: number
  private at: Vec3 | null = null
  private delay = 0
  private cutUntil = 0

  /**
   * @param reach distance in metres at which the sound plays at its own level
   * @param longestDelay seconds; each one costs memory
   */
  constructor(mixer: Mixer, reach: number, longestDelay = LONGEST_DELAY) {
    this.mixer = mixer
    this.longestDelay = longestDelay
    const { context } = mixer
    this.input = context.createGain()
    this.filter = context.createBiquadFilter()
    this.filter.type = 'lowpass'
    this.filter.Q.value = 0
    this.lag = context.createDelay(longestDelay)
    this.air = context.createGain()
    this.air.gain.value = 0
    this.panner = context.createPanner()
    this.panner.panningModel = 'HRTF'
    this.panner.distanceModel = 'inverse'
    this.panner.refDistance = reach
    this.input.connect(this.filter).connect(this.lag).connect(this.air).connect(this.panner).connect(mixer.effects)
  }

  /** How quickly loudness falls with distance: 1 is real, less carries further. */
  set falloff(value: number) {
    this.panner.rolloffFactor = value
  }

  /**
   * Call every frame, in metres.
   * @param air density between the two, as a fraction of that at the ground
   * @param carried the ears ride along with the source: its motion shifts no pitch,
   *   and it is heard at once, so a craft answers its controls however far the view is
   */
  update(at: Vec3, ears: Vec3, air: number, dt: number, carried = false) {
    const { mixer } = this
    const now = mixer.context.currentTime
    const away = distance(at, ears)
    const { gain, cutoff, delay } = heard(away, air)
    const actual = carried ? 0 : Math.min(delay, this.longestDelay)
    if (!this.at || (Math.abs(actual - this.delay) > CUT && now > this.cutUntil)) {
      // A cut: go quiet, move, and come back, instead of sweeping the pitch.
      this.delay = actual
      this.cutUntil = now + 0.1
      mixer.glide(this.air.gain, 0, 0.01)
      this.lag.delayTime.setValueAtTime(actual, now + 0.06)
    } else if (now >= this.cutUntil) {
      this.delay = Math.min(this.longestDelay, carried ? 0 : nextDelay(this.delay, actual, away - distance(this.at, ears), dt))
      mixer.glide(this.lag.delayTime, this.delay)
      mixer.glide(this.air.gain, gain * this.reaching)
    }
    mixer.glide(this.filter.frequency, cutoff)
    mixer.glide(this.panner.positionX, at[0])
    mixer.glide(this.panner.positionY, at[1])
    mixer.glide(this.panner.positionZ, at[2])
    this.at = at
  }

  remove() {
    this.panner.disconnect()
    this.input.disconnect()
  }
}
