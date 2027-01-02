import type { Mixer } from './mixer'
import { Orchestra, type Voice } from './orchestra'

/** The instruments in the scores of `CUES`; the others would only cost memory. */
export const FLIGHT_VOICES: Voice[] = ['piano', 'organ', 'cellos', 'tick', 'violins', 'bass', 'harp', 'horn']

/** A finished recording, streamed: unpacked whole, five minutes would take 100 MB. */
export class Recording {
  private readonly element = new Audio()
  private wanted = false

  constructor(mixer: Mixer) {
    this.element.preload = 'auto'
    mixer.context.createMediaElementSource(this.element).connect(mixer.tune)
  }

  open(file: string) {
    const url = `/audio/${file}`
    if (this.element.error || this.element.getAttribute('src') !== url) this.element.src = url
  }

  get ended() {
    return this.wanted && this.element.ended
  }

  /** Why it can't be played, if it can't. */
  get error() {
    return this.wanted ? this.element.error : null
  }

  play(once = false) {
    this.element.loop = !once
    this.element.currentTime = 0
    this.wanted = true
    this.resume()
  }

  stop() {
    this.wanted = false
    this.element.pause()
  }

  /** The audio clock stopping doesn't stop this by itself. */
  hold() {
    this.element.pause()
  }

  resume() {
    // Refused until the player has pressed something; the next press calls this again.
    if (this.wanted && this.element.paused && !this.element.ended) this.element.play().catch(() => {})
  }
}

/** Seconds between looks at whether a piece or a fade is over. */
const LOOK = 0.1

/** Plays one piece at a time, from a score or a recording. The newest request wins, and plays once it can. */
export class MusicPlayer {
  readonly recording: Recording
  /** Told when a piece comes to its own end or can't be played, but not when it is stopped. */
  onEnded: (() => void) | null = null
  private readonly mixer: Mixer
  private instruments: Promise<Orchestra> | null = null
  private current: Orchestra | Recording | null = null
  /** When a fading piece is over, on the audio clock. */
  private silentAt = Infinity
  /** Counts requests, so a score that loads late can't play over a newer one. */
  private request = 0

  constructor(mixer: Mixer) {
    this.mixer = mixer
    this.recording = new Recording(mixer)
    setInterval(() => this.look(), LOOK * 1000)
  }

  /** Fetches the instruments ahead of the first score. */
  prepare(): Promise<Orchestra> {
    if (!this.instruments) {
      this.instruments = Orchestra.load(this.mixer, FLIGHT_VOICES)
      this.instruments.then(
        (orchestra) => orchestra.setIntensity(1),
        () => (this.instruments = null), // the next score tries again
      )
    }
    return this.instruments
  }

  get playing() {
    return this.current !== null
  }

  play(file: string, fadeIn = 0) {
    const started = this.start(file, fadeIn)
    const { request } = this
    started.catch((error) => {
      console.error('Music did not load', error)
      if (request === this.request) this.onEnded?.()
    })
  }

  stop(fade: number) {
    this.request++
    const { context, tune } = this.mixer
    const now = context.currentTime
    tune.gain.cancelScheduledValues(now)
    tune.gain.setValueAtTime(tune.gain.value, now)
    tune.gain.linearRampToValueAtTime(0, now + fade)
    this.silentAt = now + fade
  }

  private look() {
    if (this.mixer.context.currentTime >= this.silentAt) this.silence()
    const error = this.current === this.recording && this.recording.error
    if (error) console.error('Music did not load', error)
    if (!error && !this.current?.ended) return
    this.silence()
    this.onEnded?.()
  }

  private silence() {
    this.current?.stop()
    this.current = null
    this.silentAt = Infinity
  }

  private async start(file: string, fadeIn: number) {
    const request = ++this.request
    this.silence()
    let tune: Orchestra | Recording = this.recording
    if (file.endsWith('.mid')) {
      const [orchestra, score] = await Promise.all([this.prepare(), fetchScore(file)])
      if (request !== this.request) return
      orchestra.setScore(score)
      tune = orchestra
    } else this.recording.open(file)
    tune.play(true)
    this.current = tune
    const { context, tune: fader } = this.mixer
    const now = context.currentTime
    fader.gain.cancelScheduledValues(now)
    fader.gain.setValueAtTime(fadeIn > 0 ? 0 : 1, now)
    if (fadeIn > 0) fader.gain.linearRampToValueAtTime(1, now + fadeIn)
  }
}

async function fetchScore(file: string) {
  const response = await fetch(`/audio/${file}`)
  if (!response.ok) throw new Error(`${file}: ${response.status}`)
  return response.arrayBuffer()
}
