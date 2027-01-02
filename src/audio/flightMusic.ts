/** The flight, as far as music is concerned. */
export interface FlightMoment {
  surface: 'flying' | 'landed' | 'crashed'
  bodyId: string
  /** The orbit closes and stays clear of ground and air all the way round. */
  orbiting: boolean
  /** It will within `ARRIVING` seconds, if the engine keeps burning. */
  arriving: boolean
  /** Far enough out that the body is no longer what the flight is about. */
  away: boolean
  burning: boolean
  /** Seconds until the craft hits the ground if nothing slows it; infinite if it won't, or is still rising. */
  secondsToGround: number
}

export type Situation = 'liftoff' | 'reachedOrbit' | 'orbit' | 'coast' | 'approach' | 'landed' | 'crashed'

interface Cue {
  file: string
  /** Seconds from the moment to its music, in which the piece before it fades. */
  after: number
  fadeIn: number
  /** Seconds the piece before it takes to fade. */
  clears: number
  /** Comes round again, this many seconds after it ends. */
  again?: number
}

/** Moments are first heard for themselves, this many seconds. */
const PAUSE = 7

/** What each situation sounds like. */
export const CUES: Record<Situation, Cue> = {
  // Its pause is the wait to be sure of a launch.
  liftoff: { file: 'affirmations.mp3', after: 0, fadeIn: 6, clears: 4 },
  // The one moment that is met by its music at once.
  reachedOrbit: { file: 'clair-de-lune.mid', after: 0, fadeIn: 0, clears: 1 },
  orbit: { file: 'gymnopedie-1.mid', after: PAUSE, fadeIn: 0, clears: 4, again: 120 },
  coast: { file: 'drift.mid', after: PAUSE, fadeIn: 6, clears: 4, again: 120 },
  approach: { file: 'affirmations.mp3', after: PAUSE, fadeIn: 6, clears: 4 },
  landed: { file: 'bach-prelude-1.mid', after: PAUSE, fadeIn: 0, clears: 2 },
  crashed: { file: 'chopin-prelude-4.mid', after: PAUSE, fadeIn: 0, clears: 0.2 },
}

/** Off the ground this long is a launch and not a bounce; also lets the engine be heard alone. */
const LIFTOFF = PAUSE
/** A landing counts after this long in the air, so settling on the pad is none. */
const FLIGHT = 20
/** Coasting this long settles what comes next, so a short burn changes nothing. */
const SETTLED = 5
/** The launch music fades over this long, to be gone at the moment of orbit. */
export const ARRIVING = 4
/** Final approach: this close to the ground, in seconds. */
const APPROACH = 120

export interface Action {
  /** Fade out what plays, over this many seconds. */
  stop?: number
  start?: { file: string; fadeIn: number }
}

/** Decides what plays. Knows nothing of how: feed it the flight, do what it says. */
export class MusicDirector {
  situation: Situation | null = null
  private sounding = false
  /** Seconds until the situation's piece starts; null when none is waiting. */
  private wait: number | null = null
  private launching = false
  /** From leaving the ground until orbit or beyond: coming down is no return from space yet. */
  private climbing = false
  private airborne = 0
  private settled = 0
  private unsafe = 0
  /** The body whose orbit has already been celebrated. */
  private orbited: string | null = null
  private known = false

  /** @param dt seconds of the player's time, whatever the time warp */
  step(flight: FlightMoment, dt: number): Action {
    const action: Action = {}
    const next = this.next(flight, dt)
    if (next !== this.situation) {
      this.situation = next
      const clears = next ? CUES[next].clears : ARRIVING
      if (this.sounding) action.stop = clears
      this.wait = next && Math.max(CUES[next].after, this.sounding ? clears : 0)
      this.sounding = false
    }
    if (this.wait === null) return action
    this.wait -= dt
    if (this.wait <= 0 && this.situation && action.stop === undefined) {
      this.wait = null
      this.sounding = true
      const { file, fadeIn } = CUES[this.situation]
      action.start = { file, fadeIn }
    }
    return action
  }

  /** The piece came to its own end, or could not be played. */
  ended() {
    // It was fading already, and what comes next is decided.
    if (!this.sounding) return
    this.sounding = false
    if (this.situation === 'reachedOrbit') this.situation = 'orbit'
    this.wait = (this.situation && CUES[this.situation].again) ?? null
  }

  private next(flight: FlightMoment, dt: number): Situation | null {
    const { situation } = this
    const first = !this.known
    this.known = true
    if (flight.surface !== 'flying') {
      const flown = this.airborne >= FLIGHT || situation === 'approach'
      this.airborne = 0
      this.settled = 0
      this.launching = true
      this.climbing = true
      this.orbited = null
      if (flight.surface === 'crashed') return first ? null : 'crashed'
      if (situation === 'landed') return 'landed'
      return flown ? 'landed' : null
    }

    this.airborne += dt
    if (flight.orbiting || flight.away) this.climbing = false
    this.settled = flight.burning ? 0 : this.settled + dt
    this.unsafe = flight.orbiting || flight.away ? 0 : this.unsafe + dt
    if (this.launching) {
      if (this.airborne < LIFTOFF) return situation
      this.launching = false
      return 'liftoff'
    }
    // The first orbit round a body is heard the moment it is reached, even in the middle of a burn.
    if (this.orbited !== flight.bodyId && !flight.away) {
      if (flight.orbiting) {
        this.orbited = flight.bodyId
        // A mission that begins in orbit hasn't earned the moment, nor has a fall into one from another world.
        return first || this.settled >= SETTLED ? 'orbit' : 'reachedOrbit'
      }
      if (flight.arriving) return null
    }
    if (flight.secondsToGround < APPROACH && !this.climbing) return 'approach'
    const unfinished = this.sounding || this.wait !== null
    const settled = this.settled >= SETTLED || first
    if (settled && flight.away) return situation === 'reachedOrbit' && unfinished ? situation : 'coast'
    if (settled && flight.orbiting) return situation === 'reachedOrbit' ? situation : 'orbit'
    // Coming down from orbit, its music ends and leaves the quiet before the approach.
    if (this.unsafe >= SETTLED && (situation === 'orbit' || situation === 'reachedOrbit')) return null
    return situation
  }
}

/**
 * Seconds until something falling freely reaches the ground.
 * @param down speed toward the ground, m/s
 * @param across speed along it, which holds the craft up in part
 */
export function fallTime(height: number, down: number, across: number, distance: number, gm: number): number {
  const pull = gm / distance ** 2 - across ** 2 / distance
  if (down <= 0) return Infinity
  if (Math.abs(pull) < 1e-6) return height / down
  const root = down ** 2 + 2 * pull * height
  return root < 0 ? Infinity : (Math.sqrt(root) - down) / pull
}
