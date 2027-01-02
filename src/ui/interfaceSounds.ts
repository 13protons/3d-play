import { Mixer } from '../audio/mixer'
import { useSoundStore } from '../state/sound'

const SOUNDS = {
  press: ['click-1', 'click-2', 'click-3', 'click-4'],
  on: ['switch-on'],
  off: ['switch-off'],
  confirm: ['confirm'],
  denied: ['denied'],
  note: ['note'],
} as const
export type InterfaceSound = keyof typeof SOUNDS

const LOUDNESS = 0.5
/** Semitones of the five-note scale, on which any two notes sound well together. */
const SCALE = [0, 2, 4, 7, 9]
/** The step that plays as recorded, so that steps either side of it are stretched least. */
const RECORDED_STEP = 3

/** How fast to play the recorded note for a step of the scale: higher steps, higher notes. */
export function noteRate(step: number): number {
  const semitones = (s: number) => SCALE[((s % SCALE.length) + SCALE.length) % SCALE.length] + 12 * Math.floor(s / SCALE.length)
  return 2 ** ((semitones(step) - semitones(RECORDED_STEP)) / 12)
}

/**
 * The sound and step for a click, or null for silence. Any element can choose with
 * `data-sound` (and `data-step` for notes) for itself and all inside it; otherwise
 * buttons and links click, and those with an on and an off switch.
 */
export function soundFor(target: Element): { sound: InterfaceSound; step: number } | null {
  const control = target.closest<HTMLElement>('button, a[href], select, summary')
  if (!control) return null
  const chosen = control.closest<HTMLElement>('[data-sound]')?.dataset.sound
  if (chosen) return chosen in SOUNDS ? { sound: chosen as InterfaceSound, step: Number(control.dataset.step ?? 0) } : null
  const state = control.getAttribute('aria-pressed') ?? control.getAttribute('aria-expanded')
  return { sound: state === null ? 'press' : state === 'true' ? 'off' : 'on', step: 0 }
}

let mixer: Mixer | undefined

/** Does nothing until `startInterfaceSounds`. `step` picks the note of the scale. */
export function playInterface(sound: InterfaceSound, step = 0) {
  const into = mixer
  if (!into) return
  const files = SOUNDS[sound]
  const rate = sound === 'note' ? noteRate(step) : 0.96 + 0.08 * Math.random()
  into.load(files[Math.floor(Math.random() * files.length)]).then(
    (buffer) => into.once(buffer, into.effects, LOUDNESS, rate),
    (error) => console.error('Interface sound did not load', error),
  )
}

/** Gives every button in the app its sound. These keep playing while a flight, which has its own mixer, is paused. */
export function startInterfaceSounds() {
  if (mixer || typeof AudioContext === 'undefined') return
  const started = (mixer = new Mixer())
  for (const file of Object.values(SOUNDS).flat()) started.load(file).catch(() => {})
  started.output.gain.value = useSoundStore.getState().volume
  useSoundStore.subscribe(({ volume }) => started.glide(started.output.gain, volume))
  // Browsers keep a page silent until the player does something.
  const wake = () => void started.context.resume()
  window.addEventListener('pointerdown', wake)
  window.addEventListener('keydown', wake)
  // Before the click is handled, as that may change the button or take it away.
  document.addEventListener('click', ({ target }) => {
    const found = target instanceof Element && soundFor(target)
    if (found) playInterface(found.sound, found.step)
  }, { capture: true })
}
