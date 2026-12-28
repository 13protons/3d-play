/**
 * Bell-nozzle proportions, mirrored from `buildStage()` in the part builders.
 *
 * The runtime only ever loads baked `.glb` and deliberately imports nothing from
 * the builders, so these cannot be shared code — if a nozzle's shape changes
 * there, these must follow or the plume detaches from the exit plane
 * and landed craft float or sink.
 */
export const NOZZLE_LENGTH_PER_RADIUS = 1.2
export const NOZZLE_EXIT_RADIUS_PER_RADIUS = 0.7

/**
 * Where the engine plume starts, in the part's local frame (metres, −Z aft).
 *
 * This is the bell's *exit plane*, not the engine's attachment point. The throat
 * sits on the tank's aft face at −length/2 and the bell opens a further
 * radius × 1.2 aft, so anchoring at the attachment point buries the plume inside
 * the bell — invisible while parts were bare primitives, obvious once they were
 * baked with real nozzle geometry.
 */
export function nozzleExitZ(length: number, radius: number): number {
  return -length / 2 - radius * NOZZLE_LENGTH_PER_RADIUS
}

/** Radius of the bell's mouth, which is where the plume is widest. */
export function nozzleExitRadius(radius: number): number {
  return radius * NOZZLE_EXIT_RADIUS_PER_RADIUS
}
