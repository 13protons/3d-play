/** Milliseconds between frames: 60 a second at most, however fast the screen is. */
const FRAME_MS = 1000 / 60
/** Screens and their timestamps are not exact: a frame this early still counts. */
const EARLY_MS = 1

let asked = NaN
let answer = true
let due = 0

/**
 * Whether to do this animation frame's work, given the time its callback received. All loops of
 * one frame get the same answer, so the simulation and the picture stay in step.
 */
export function isFrameDue(now: number): boolean {
  if (now === asked) return answer
  asked = now
  // Never wait longer than a frame, even if the clock was set back.
  answer = now >= due - EARLY_MS || now < due - FRAME_MS - EARLY_MS
  // Counting on from when it was due averages 60 on screens that are no multiple of it, such as 144 Hz.
  if (answer) due = now >= due && now < due + FRAME_MS ? due + FRAME_MS : now + FRAME_MS
  return answer
}
