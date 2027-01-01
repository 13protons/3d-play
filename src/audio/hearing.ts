/** Metres per second, in air near the ground. */
export const SOUND_SPEED = 340
/** Height over which the air thins by a factor of e, in metres. */
const AIR_SCALE_HEIGHT = 8000

export function airAt(height: number): number {
  return Math.exp(-Math.max(0, height) / AIR_SCALE_HEIGHT)
}

export interface Heard {
  /** 0–1, from thin air alone. Distance is the panner's job. */
  gain: number
  /** Highest frequency that gets through, in Hz. */
  cutoff: number
  /** Seconds the sound takes to arrive. */
  delay: number
}

/** What is left of a sound after crossing the air between it and the listener. */
export function heard(distance: number, sourceHeight: number, listenerHeight: number): Heard {
  // The thinner end limits what gets across.
  const air = Math.min(airAt(sourceHeight), airAt(listenerHeight))
  return {
    gain: air < 0.001 ? 0 : Math.sqrt(air),
    // shortcut: a curve that matches how far-off rockets sound (a 20 km launch is
    // all rumble), not measured absorption per frequency; replace if weather matters.
    cutoff: Math.max(120, 20000 / (1 + distance / 250)),
    delay: distance / SOUND_SPEED,
  }
}

/** Loudness of the three engine recordings at a throttle from 0 to 1. */
export function engineMix(throttle: number): { deep: number; body: number; near: number } {
  // The rumble comes first and the crackle last, so more throttle changes the
  // character of the sound and not only its loudness.
  return { deep: Math.sqrt(throttle), body: throttle, near: throttle ** 2 }
}

/** Loudness of air rushing past, from its density and the craft's speed (m/s). */
export function airRush(height: number, speed: number): number {
  const pressure = 0.5 * 1.225 * airAt(height) * speed ** 2
  return Math.min(1, pressure / 35000)
}

/**
 * How loud each voice plays at an intensity from 0 (drifting) to 1 (everything).
 * Voices join in order, each fading in over a fifth of the range.
 */
export function voiceLevel(joinsAt: number, intensity: number): number {
  return Math.min(1, Math.max(0, (intensity - joinsAt) / 0.2 + (joinsAt === 0 ? 1 : 0)))
}

/** Seconds of delay that may be made up per second: a pitch error too small to notice. */
const CATCH_UP = 0.03

/**
 * The delay to play after `dt` seconds. Its rate of change is what shifts the
 * pitch, so only the source's own motion moves it freely: swinging the camera
 * around a craft would otherwise make the engine howl.
 *
 * @param approach change in distance due to the source moving, in metres
 */
export function nextDelay(current: number, actual: number, approach: number, dt: number): number {
  // shortcut: a source closing faster than sound would play backwards, so it is
  // held just below that; a real sonic boom needs its own sound.
  const moved = current + Math.max(-0.9 * dt, approach / SOUND_SPEED)
  const error = actual - moved
  return Math.max(0, moved + Math.sign(error) * Math.min(Math.abs(error), CATCH_UP * dt))
}
