export type Vec3 = readonly [number, number, number]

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

/**
 * What is left of a sound after crossing the air between it and the listener.
 * @param air density where it is thinnest, as a fraction of that at the ground
 */
export function heard(distance: number, air: number): Heard {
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

/** Loudness of air rushing past, from its dynamic pressure in Pa. */
export function airRush(dynamicPressure: number): number {
  return Math.min(1, dynamicPressure / 35000)
}

/** How hard the air shakes the craft near the speed of sound: most at Mach 1, none outside 0.8–1.2. */
export function transonicShake(mach: number): number {
  return Math.max(0, 1 - Math.abs(mach - 1) / 0.2)
}

/** Sideways push of the air, as a multiple of the craft's weight, at which it shakes its worst. */
const WORST_SIDE_LOAD = 0.5

/** How hard the air pushes the craft aside, 0–1, from the force across its nose in N and its mass in kg. */
export function sideStrain(force: number, mass: number): number {
  return Math.min(1, force / (mass * 9.81 * WORST_SIDE_LOAD))
}

/**
 * How much of a craft's sound reaches a place, 0–1. Faster than sound, all of it
 * trails behind in a cone, narrower the faster it goes.
 *
 * @param toEars from the craft to the ears
 * @param heading unit vector of the craft's way through the air
 */
export function insideCone(toEars: Vec3, heading: Vec3, mach: number): number {
  const away = Math.hypot(...toEars)
  if (mach <= 1 || away === 0) return 1
  const behind = -(toEars[0] * heading[0] + toEars[1] * heading[1] + toEars[2] * heading[2]) / away
  const edge = Math.sqrt(1 - 1 / mach ** 2)
  // A soft edge, so a camera swung through it fades and does not click.
  return Math.min(1, Math.max(0, (behind - edge) / 0.1 + 0.5))
}

/**
 * Loudness of a craft's own hull to those aboard, as a multiple of its usual level.
 * It takes over as the sound outside is lost, so an engine is never silent to its pilot.
 *
 * @param outside how much of the sound outside gets to the ears, 0–1
 */
export function throughHull(outside: number, distance: number): number {
  // However far the view pulls back, the player still flies this craft.
  const aboard = Math.max(0.6, 100 / Math.max(100, distance))
  return aboard * (0.35 + 0.55 * (1 - outside))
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
  // shortcut: this is the shift for moving ears, close enough for a slow source. One that
  // recedes faster than sound plays backwards; put right before the game gets outside views.
  const moved = current + Math.max(-0.9 * dt, approach / SOUND_SPEED)
  const error = actual - moved
  return Math.max(0, moved + Math.sign(error) * Math.min(Math.abs(error), CATCH_UP * dt))
}

/** Radians per second at which a servo sounds flat out. */
const FAST_SERVO = 0.26
/** Share of that below which it only holds still against the load. */
const SLOWEST_SERVO = 0.04

/** How fast each part's servo turned between two readings `seconds` apart, 0–1. */
export function servoSpeeds(before: ServoAngles, after: ServoAngles, seconds: number): Map<string, number> {
  const old = new Map(before.map(([id, ...angles]) => [id, angles]))
  return new Map(after.map(([id, x, y = 0]) => {
    const [fromX, fromY = 0] = old.get(id) ?? [x, y]
    const speed = seconds > 0 ? Math.hypot(x - fromX, y - fromY) / seconds / FAST_SERVO : 0
    return [id, speed < SLOWEST_SERVO ? 0 : Math.min(1, speed)]
  }))
}
export type ServoAngles = readonly (readonly [id: string, x: number, y?: number])[]
