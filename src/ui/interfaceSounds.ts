import { audio } from '../audio/service'
import { WARP_RATES } from '../sim/warp'

export const SOUNDS = {
  press: ['click-1', 'click-2', 'click-3', 'click-4'],
  on: ['switch-on'],
  off: ['switch-off'],
  confirm: ['confirm'],
  denied: ['denied'],
  faster: ['time-faster'],
  slower: ['time-slower'],
} as const
export type InterfaceSound = keyof typeof SOUNDS

const LOUDNESS = 0.5
/** The step that plays as recorded, so that steps either side of it are stretched least. */
const RECORDED_STEP = 3

/** How fast to play the motor for a time speed. Semitones, as wider steps make a tune of it. */
export const motorRate = (step: number) => 2 ** ((step - RECORDED_STEP) / 12)

/**
 * The sound for a click, or null for silence. Any element can choose with
 * `data-sound` for itself and all inside it; otherwise
 * buttons and links click, and those with an on and an off switch.
 */
export function soundFor(target: Element): InterfaceSound | null {
  const control = target.closest<HTMLElement>('button, a[href], select, summary')
  if (!control) return null
  const chosen = control.closest<HTMLElement>('[data-sound]')?.dataset.sound
  if (chosen) return chosen in SOUNDS ? (chosen as InterfaceSound) : null
  const state = control.getAttribute('aria-pressed') ?? control.getAttribute('aria-expanded')
  return state === null ? 'press' : state === 'true' ? 'off' : 'on'
}

let started = false

/** Does nothing until `startInterfaceSounds`. */
export function playInterface(sound: InterfaceSound, rate = 0.96 + 0.08 * Math.random()) {
  if (!started) return
  const files = SOUNDS[sound]
  audio().press(files[Math.floor(Math.random() * files.length)], LOUDNESS, rate)
}

/** The motor that marks a change of time speed, higher the faster time runs. */
export function playTimeSpeed(rate: number, before: number) {
  playInterface(rate > before ? 'faster' : 'slower', motorRate(WARP_RATES.findIndex((one) => one === rate)))
}

/** Gives every button in the app its sound. */
export function startInterfaceSounds() {
  if (started || typeof AudioContext === 'undefined') return
  started = true
  audio().prepare(Object.values(SOUNDS).flat())
  // Before the click is handled, as that may change the button or take it away.
  document.addEventListener('click', ({ target }) => {
    const found = target instanceof Element && soundFor(target)
    if (found) playInterface(found)
  }, { capture: true })
}
