import { useSoundStore } from '../state/sound'
import type { Hit, SoundPart } from './breakup'
import { CraftSound } from './craftSound'
import { Mixer } from './mixer'
import { MusicPlayer } from './player'

/** A noise later than this no longer seems to come from what caused it, in seconds. */
const LATE = 0.3

/** The craft as its flight describes it, whether or not its sounds are here yet. */
export class CraftVoice {
  private sound: CraftSound | null = null
  private parts: readonly SoundPart[] = []
  private removed = false
  private readonly context: BaseAudioContext

  constructor(context: BaseAudioContext, loading: Promise<CraftSound>) {
    this.context = context
    loading.then(
      (sound) => {
        if (this.removed) return sound.remove()
        this.sound = sound
        sound.setParts(this.parts)
      },
      (error) => console.error('Flight sounds did not load', error),
    )
  }

  setParts(parts: readonly SoundPart[]) {
    this.parts = parts
    this.sound?.setParts(parts)
  }

  /** Call every frame: steady sounds join in as they should be by then. */
  update(...now: Parameters<CraftSound['update']>) {
    this.sound?.update(...now)
  }

  /** What breaks before it can be heard stays silent. */
  strike(hits: readonly Hit[]) {
    if (this.context.state === 'running') this.sound?.strike(hits)
  }

  remove() {
    this.removed = true
    this.sound?.remove()
  }
}

/** Plays a recording now, or not at all if it can't start soon enough. */
export async function playSoon(mixer: Mixer, file: string, volume: number, rate: number) {
  const asked = performance.now()
  const buffer = await mixer.load(file)
  await mixer.context.resume()
  if (performance.now() - asked < LATE * 1000) mixer.once(buffer, mixer.effects, volume, rate)
}

/**
 * All the app's sound. Ask for anything at any time, whatever state audio is in:
 * music and steady sounds start when they can, and one-off noises then too or never.
 */
class AudioService {
  /** Stands still while the game is paused. */
  private readonly game = new Mixer()
  /** Buttons are heard even then. */
  private readonly buttons = new Mixer()
  readonly music = new MusicPlayer(this.game)
  private paused = false

  constructor() {
    const { game, buttons } = this
    const apply = ({ effects, music }: { effects: number; music: number }) => {
      buttons.glide(buttons.effects.gain, effects)
      // Music sits under the effects, with room for it beside a full roar.
      game.glide(game.effects.gain, 0.8 * effects)
      game.glide(game.music.gain, 0.5 * music, 0.3)
    }
    apply(useSoundStore.getState())
    useSoundStore.subscribe(apply)
    // Browsers keep a page silent until the player does something.
    const wake = () => {
      void buttons.context.resume()
      this.settle()
    }
    window.addEventListener('pointerdown', wake)
    window.addEventListener('keydown', wake)
    // The game stands still in a hidden tab.
    document.addEventListener('visibilitychange', () => this.settle())
  }

  /** The game's own clock for sound, in seconds. It stands still while paused or not yet allowed to play. */
  get time() {
    return this.game.context.currentTime
  }

  craft(): CraftVoice {
    const loading = CraftSound.load(this.game)
    // The instruments are big, and needed later.
    loading.then(() => this.music.prepare(), () => {})
    return new CraftVoice(this.game.context, loading)
  }

  listen(...ears: Parameters<Mixer['listen']>) {
    this.game.listen(...ears)
  }

  /** @param roar engine power, 0–1, which music rises above */
  blend(roar: number) {
    this.game.blend(roar, this.music.playing && useSoundStore.getState().music > 0)
  }

  press(file: string, volume: number, rate: number) {
    playSoon(this.buttons, file, volume, rate).catch((error) => console.error('Interface sound did not load', error))
  }

  /** Fetches ahead what `press` will play. */
  prepare(files: readonly string[]) {
    for (const file of files) this.buttons.load(file).catch(() => {})
  }

  setPaused(paused: boolean) {
    this.paused = paused
    this.settle()
  }

  private settle() {
    if (this.paused || document.hidden) {
      void this.game.context.suspend()
      this.music.recording.hold()
    } else {
      void this.game.context.resume()
      this.music.recording.resume()
    }
  }
}

let service: AudioService | undefined
/** Made at the first call, as a page without a window has no sound. */
export const audio = () => (service ??= new AudioService())
