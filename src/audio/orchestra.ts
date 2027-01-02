import { Midi } from '@tonejs/midi'
import type { Mixer } from './mixer'
import { voiceLevel } from './hearing'

interface Sample {
  midi: number
  /** Where it starts in the instrument's file, in seconds. */
  at: number
  seconds: number
  /** The part a held note repeats, in seconds from `at`. */
  loop?: [number, number]
}

/** The order the voices join in, where they sit, and how long they ring on. */
export const VOICES = {
  spiccato: { joinsAt: 0, volume: 0.5, pan: 0.2, release: 0.3 },
  piano: { joinsAt: 0, volume: 0.9, pan: -0.25, release: 0.5 },
  organ: { joinsAt: 0, volume: 0.6, pan: 0, release: 1 },
  cellos: { joinsAt: 0, volume: 0.55, pan: 0.3, release: 0.5 },
  tick: { joinsAt: 0.1, volume: 0.35, pan: 0.2, release: 0.1 },
  violins: { joinsAt: 0.15, volume: 0.4, pan: -0.4, release: 0.5 },
  bass: { joinsAt: 0.3, volume: 0.7, pan: 0.45, release: 0.4 },
  harp: { joinsAt: 0.45, volume: 0.6, pan: -0.55, release: 0.8 },
  horn: { joinsAt: 0.35, volume: 0.7, pan: 0.15, release: 0.3 },
  snare: { joinsAt: 0.45, volume: 0.6, pan: -0.1, release: 0.4 },
  timpani: { joinsAt: 0.5, volume: 1, pan: 0.1, release: 1 },
} as const
export type Voice = keyof typeof VOICES

/** The voice for a track of any MIDI file: by its name, or by its standard instrument number. */
export function voiceFor(name: string, program: number): Voice {
  const named = (Object.keys(VOICES) as Voice[]).find((voice) => name.toLowerCase().startsWith(voice))
  if (named) return named
  if (program === 47) return 'timpani'
  if (program === 46 || (program >= 24 && program < 32)) return 'harp'
  if (program === 43 || (program >= 32 && program < 40)) return 'bass'
  if (program === 42) return 'cellos'
  if (program >= 56 && program < 72) return 'horn'
  if (program >= 40 && program < 104) return 'violins'
  return 'piano'
}

export function nearestSample<T extends { midi: number }>(samples: readonly T[], midi: number): T {
  return samples.reduce((best, s) => (Math.abs(s.midi - midi) < Math.abs(best.midi - midi) ? s : best))
}

/** Finished recordings are already as loud as they go; this leaves room for the engine. */
const RECORDING_VOLUME = 0.7

/** Notes are handed to the audio clock this far ahead, so a slow frame can't be heard. */
const AHEAD = 1.5

/** Plays a MIDI score on recorded instruments, or a finished recording, over and over. */
export class Orchestra {
  private readonly mixer: Mixer
  private readonly samples: Record<Voice, Sample[]>
  private readonly buffers: Record<Voice, AudioBuffer>
  private readonly buses: Record<Voice, GainNode>
  private readonly muted = new Set<Voice>()
  private readonly playing = new Set<AudioBufferSourceNode>()
  private notes: { voice: Voice; midi: number; time: number; duration: number; velocity: number }[] = []
  /** Played whole in place of the notes, when set. */
  private recording: AudioBuffer | null = null
  private length = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private startedAt = 0
  private next = 0
  private intensity = 0
  /** All the players together, raised when there is a roar to be heard over. */
  private readonly swell: GainNode

  private constructor(mixer: Mixer, samples: Record<Voice, Sample[]>, buffers: Record<Voice, AudioBuffer>) {
    this.mixer = mixer
    this.samples = samples
    this.buffers = buffers
    const { context } = mixer
    const hall = context.createConvolver()
    hall.buffer = hallResponse(context)
    const wet = context.createGain()
    wet.gain.value = 0.35
    this.swell = context.createGain()
    this.swell.connect(mixer.music)
    hall.connect(wet).connect(this.swell)
    this.buses = Object.fromEntries(
      Object.entries(VOICES).map(([voice, { pan }]) => {
        const bus = context.createGain()
        bus.gain.value = 0
        const seat = context.createStereoPanner()
        seat.pan.value = pan
        bus.connect(seat)
        seat.connect(this.swell)
        seat.connect(hall)
        return [voice, bus]
      }),
    ) as Record<Voice, GainNode>
  }

  static async load(mixer: Mixer): Promise<Orchestra> {
    const voices = Object.keys(VOICES) as Voice[]
    const [samples, ...buffers] = await Promise.all([
      fetch('/audio/orchestra.json').then((r) => r.json() as Promise<Record<Voice, Sample[]>>),
      ...voices.map((voice) => mixer.load(`orchestra-${voice}`)),
    ])
    const byVoice = Object.fromEntries(voices.map((voice, i) => [voice, buffers[i]])) as Record<Voice, AudioBuffer>
    const orchestra = new Orchestra(mixer, samples, byVoice)
    orchestra.setScore(await fetch('/audio/ascent.mid').then((r) => r.arrayBuffer()))
    return orchestra
  }

  /** @param file the bytes of a .mid file; throws if it isn't one */
  setScore(file: ArrayBuffer) {
    const score = new Midi(file)
    const notes = score.tracks
      .filter((track) => track.channel !== 9) // drum kit: no such samples
      .flatMap((track) => {
        const voice = voiceFor(track.name, track.instrument.number)
        return track.notes.map(({ midi, time, duration, velocity }) => ({ voice, midi, time, duration, velocity }))
      })
      .sort((a, b) => a.time - b.time)
    if (notes.length === 0) throw new Error('That file has no notes to play.')
    const wasPlaying = this.timer !== undefined
    this.stop()
    this.recording = null
    this.notes = notes
    // Repeat on a bar line, letting the last notes ring over the start.
    const [beats, unit] = score.header.timeSignatures[0]?.timeSignature ?? [4, 4]
    const bar = score.header.ppq * beats * (4 / unit)
    this.length = score.header.ticksToSeconds(Math.max(1, Math.round(score.durationTicks / bar)) * bar)
    if (wasPlaying) this.play()
  }

  /**
   * shortcut: holds the whole recording unpacked, about 100 MB for five minutes; stream it before it goes into flight
   * @param file the bytes of an audio file; rejects if it isn't one
   */
  async setRecording(file: ArrayBuffer) {
    const recording = await this.mixer.context.decodeAudioData(file)
    const wasPlaying = this.timer !== undefined
    this.stop()
    this.recording = recording
    this.notes = [{ voice: 'piano', midi: 60, time: 0, duration: recording.duration, velocity: 1 }]
    this.length = recording.duration
    if (wasPlaying) this.play()
  }

  play() {
    if (this.timer !== undefined) return
    this.startedAt = this.mixer.context.currentTime + 0.1
    this.next = 0
    this.schedule()
    this.timer = setInterval(() => this.schedule(), 250)
  }

  stop() {
    clearInterval(this.timer)
    this.timer = undefined
    for (const source of this.playing) source.stop()
    this.playing.clear()
  }

  /** @param roar engine power, 0–1: the players rise above it, and it makes room for them */
  setIntensity(intensity: number, roar = 0) {
    this.intensity = intensity
    this.mixer.makeRoom(this.timer === undefined ? 0 : roar)
    this.mixer.glide(this.swell.gain, 1 + 1.2 * roar, 0.8)
    for (const voice of Object.keys(VOICES) as Voice[]) {
      const { joinsAt, volume } = VOICES[voice]
      const level = this.muted.has(voice) ? 0 : voiceLevel(joinsAt, intensity) * volume
      this.mixer.glide(this.buses[voice].gain, level, 0.8)
    }
  }

  setMuted(voice: Voice, muted: boolean) {
    if (muted) this.muted.add(voice)
    else this.muted.delete(voice)
    this.setIntensity(this.intensity)
  }

  private schedule() {
    const until = this.mixer.context.currentTime + AHEAD
    for (;;) {
      const note = this.notes[this.next % this.notes.length]
      const round = Math.floor(this.next / this.notes.length)
      const when = this.startedAt + round * this.length + note.time
      if (when > until) return
      this.next++
      // Late notes, after the tab was asleep, are dropped and not played in a heap.
      if (when >= this.mixer.context.currentTime) this.sound(note, when)
    }
  }

  private sound(note: Orchestra['notes'][number], when: number) {
    const { context } = this.mixer
    if (this.recording) {
      const whole = context.createBufferSource()
      whole.buffer = this.recording
      const gain = context.createGain()
      gain.gain.value = RECORDING_VOLUME
      whole.connect(gain).connect(this.swell)
      whole.onended = () => {
        this.playing.delete(whole)
        gain.disconnect()
      }
      whole.start(when)
      this.playing.add(whole)
      return
    }
    const sample = nearestSample(this.samples[note.voice], note.midi)
    const { release } = VOICES[note.voice]
    const source = context.createBufferSource()
    source.buffer = this.buffers[note.voice]
    source.playbackRate.value = 2 ** ((note.midi - sample.midi) / 12)
    if (sample.loop) {
      source.loop = true
      source.loopStart = sample.at + sample.loop[0]
      source.loopEnd = sample.at + sample.loop[1]
    }
    // Soft notes are duller as well as quieter.
    const tone = context.createBiquadFilter()
    tone.type = 'lowpass'
    tone.Q.value = 0
    tone.frequency.value = 1200 + 9000 * note.velocity
    const gain = context.createGain()
    gain.gain.setValueAtTime(note.velocity, when)
    // Plucked and drummed notes ring on; a piano's stop when key and pedal are let go.
    const ends = sample.loop || note.voice === 'piano' ? when + note.duration : when + Math.max(note.duration, 2)
    gain.gain.setTargetAtTime(0, ends, release / 3)
    source.connect(tone).connect(gain).connect(this.buses[note.voice])
    source.onended = () => {
      this.playing.delete(source)
      gain.disconnect()
    }
    source.start(when, sample.at)
    source.stop(
      sample.loop ? ends + release * 2 : Math.min(ends + release * 2, when + sample.seconds / source.playbackRate.value),
    )
    this.playing.add(source)
  }
}

/** Echoes of a mid-sized hall, dying away over two seconds. Shapes the music; never heard on its own. */
function hallResponse(context: BaseAudioContext): AudioBuffer {
  const length = context.sampleRate * 2.2
  const response = context.createBuffer(2, length, context.sampleRate)
  for (let side = 0; side < 2; side++) {
    const data = response.getChannelData(side)
    let smooth = 0
    for (let i = 0; i < length; i++) {
      const t = i / length
      // Walls soak up high notes first, so the tail darkens.
      smooth += (Math.random() * 2 - 1 - smooth) * (0.5 - 0.4 * t)
      data[i] = smooth * Math.exp(-6 * t)
    }
  }
  return response
}
