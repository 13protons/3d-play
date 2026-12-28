export type Vec3 = [number, number, number]

export interface SunOccluder {
  id: string
  position: Vec3
  radius: number
}

export function isSunOccluded(
  observerPosition: Vec3,
  sunPosition: Vec3,
  occluders: SunOccluder[],
): boolean {
  const sx = sunPosition[0] - observerPosition[0]
  const sy = sunPosition[1] - observerPosition[1]
  const sz = sunPosition[2] - observerPosition[2]
  const sunDistanceSq = sx * sx + sy * sy + sz * sz

  if (sunDistanceSq === 0) return false

  for (const occluder of occluders) {
    const ox = occluder.position[0] - observerPosition[0]
    const oy = occluder.position[1] - observerPosition[1]
    const oz = occluder.position[2] - observerPosition[2]

    const t = (ox * sx + oy * sy + oz * sz) / sunDistanceSq
    if (t <= 0 || t >= 1) continue

    const closestX = sx * t
    const closestY = sy * t
    const closestZ = sz * t
    const dx = ox - closestX
    const dy = oy - closestY
    const dz = oz - closestZ

    if (dx * dx + dy * dy + dz * dz <= occluder.radius * occluder.radius) {
      return true
    }
  }

  return false
}

export function projectDistantSphere(
  observerPosition: Vec3,
  bodyPosition: Vec3,
  bodyRadius: number,
  renderDistance: number,
): { position: Vec3; radius: number } {
  const dx = bodyPosition[0] - observerPosition[0]
  const dy = bodyPosition[1] - observerPosition[1]
  const dz = bodyPosition[2] - observerPosition[2]
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)

  if (distance === 0) {
    return { position: [0, 0, 0], radius: bodyRadius }
  }

  const scale = renderDistance / distance
  return {
    position: [dx * scale, dy * scale, dz * scale],
    radius: bodyRadius * scale,
  }
}

export function directionalLightPosition(
  observerPosition: Vec3,
  lightPosition: Vec3,
  distance: number,
): Vec3 {
  const dx = lightPosition[0] - observerPosition[0]
  const dy = lightPosition[1] - observerPosition[1]
  const dz = lightPosition[2] - observerPosition[2]
  const magnitude = Math.hypot(dx, dy, dz)
  if (magnitude === 0) return [0, 0, 0]
  const scale = distance / magnitude
  return [dx * scale, dy * scale, dz * scale]
}

export function vehicleSceneSunLightPosition(
  observerPosition: Vec3,
  sunPosition: Vec3,
  distance: number,
): Vec3 {
  return directionalLightPosition(observerPosition, sunPosition, distance)
}

/** Sun-light intensity at full sun. Named so callers can recover a 0..1 ratio. */
export const VEHICLE_SUN_LIGHT_MAX_INTENSITY = 2

/**
 * Target sun-light intensity for the vehicle view, scaled by how much of the
 * sun's disc is covered (sunCoverageFraction): full sun in open space, dimmed
 * through partial eclipse phases, zero at totality / inside a body's shadow.
 * The caller eases the light toward this target over a fraction of a second
 * so shadow crossings sweep rather than pop.
 */
export function vehicleSceneSunLightIntensity(sunCoverage: number): number {
  return VEHICLE_SUN_LIGHT_MAX_INTENSITY * (1 - Math.min(1, Math.max(0, sunCoverage)))
}

/**
 * Floor under the parts' reflected-environment brightness at total eclipse. Not
 * zero: a craft in a planet's shadow is still washed by light bounced off the
 * planet below it, and taking the reflection to nothing makes the craft vanish
 * into the background instead of reading as "in shadow".
 */
export const PART_ENV_MAP_SHADOW_FLOOR = 0.12

/**
 * How brightly the baked parts' metals reflect their environment, given how
 * sunlit the craft is (0 = totality, 1 = open sun).
 *
 * The environment map is a static gradient with no notion of where the sun is,
 * so on its own it leaves the craft fully lit inside a planet's shadow. Feeding
 * this the same eased value the directional light uses keeps the two in
 * lockstep, so entering shadow dims reflection and direct light together.
 */
export function partEnvMapIntensityForSunlight(
  baseIntensity: number,
  sunlitFraction: number,
): number {
  const lit = Math.min(1, Math.max(0, sunlitFraction))
  return baseIntensity * (PART_ENV_MAP_SHADOW_FLOOR + (1 - PART_ENV_MAP_SHADOW_FLOOR) * lit)
}

/**
 * Fraction of the sun's disc covered by the best-placed occluder, using TRUE
 * angular sizes (independent of any drawn exaggeration). Standard circle-
 * overlap area: 0 when the discs are clear of each other, the lens-area
 * fraction through partial phases, capped at the area ratio for an annular
 * pass and at 1 for totality. Drives eclipse dimming — sunlight scales with
 * the uncovered photosphere, so totality actually goes dark.
 */
export function sunCoverageFraction(
  observerPosition: Vec3,
  sunPosition: Vec3,
  sunRadius: number,
  occluders: SunOccluder[],
): number {
  const sx = sunPosition[0] - observerPosition[0]
  const sy = sunPosition[1] - observerPosition[1]
  const sz = sunPosition[2] - observerPosition[2]
  const sunDistance = Math.hypot(sx, sy, sz)
  if (sunDistance === 0) return 0
  const R = sunRadius / sunDistance // sun angular radius

  let best = 0
  for (const occluder of occluders) {
    const ox = occluder.position[0] - observerPosition[0]
    const oy = occluder.position[1] - observerPosition[1]
    const oz = occluder.position[2] - observerPosition[2]
    const occDistance = Math.hypot(ox, oy, oz)
    if (occDistance === 0 || occDistance >= sunDistance) continue
    // asin, not the small-angle ratio: from low orbit a planet fills most of the sky.
    const r = Math.asin(Math.min(1, occluder.radius / occDistance)) // occluder angular radius

    const cos = (sx * ox + sy * oy + sz * oz) / (sunDistance * occDistance)
    const d = Math.acos(Math.min(1, Math.max(-1, cos))) // angular separation

    let coverage = 0
    if (d >= R + r) {
      coverage = 0
    } else if (d <= Math.abs(r - R)) {
      // Concentric-enough: full cover (total) or the area ratio (annular).
      coverage = r >= R ? 1 : (r * r) / (R * R)
    } else {
      // Lens area of two overlapping discs.
      const lens =
        R * R * Math.acos((d * d + R * R - r * r) / (2 * d * R)) +
        r * r * Math.acos((d * d + r * r - R * R) / (2 * d * r)) -
        0.5 * Math.sqrt((-d + r + R) * (d + r - R) * (d - r + R) * (d + r + R))
      coverage = lens / (Math.PI * R * R)
    }
    best = Math.max(best, Math.min(1, coverage))
  }
  return best
}

// distantBodyApparentScale ramp, in distance/radius: at NEAR the body is
// clearly "where you are" and draws true; by FAR it's celestial scenery and
// gets the full perceptual exaggeration.
// Perceptual exaggeration cap for distant bodies (sun, moon, far planets) —
// see distantBodyApparentScale. One shared factor keeps eclipse coverage
// honest: sun and occluder inflate together.
export const DISTANT_BODY_APPARENT_SCALE = 2.5
const APPARENT_SCALE_NEAR_RATIO = 10
const APPARENT_SCALE_FAR_RATIO = 50

/**
 * Perceptual size exaggeration for distant bodies in the vehicle view. At a
 * 50° fov the sun's (or moon's) true half-degree disc is ~a dozen pixels —
 * optically correct but far smaller than the eye's impression (why sunsets
 * and moonrises disappoint in photos); games conventionally draw them 2–4×.
 *
 * Applying ONE distance-ramped factor to every body keeps eclipses honest for
 * free: whenever an occluder's disc is comparable to the sun's, both bodies
 * are deep in the "far" regime and inflate by the same factor, so a body that
 * geometrically covers the sun still covers it on screen. Bodies you are
 * landed on or orbiting stay true-size.
 */
export function distantBodyApparentScale(
  distance: number,
  radius: number,
  maxScale: number,
): number {
  if (radius <= 0) return 1
  const ratio = distance / radius
  const t = Math.min(
    1,
    Math.max(0, (ratio - APPARENT_SCALE_NEAR_RATIO) / (APPARENT_SCALE_FAR_RATIO - APPARENT_SCALE_NEAR_RATIO)),
  )
  return 1 + (maxScale - 1) * t
}

export const LOW_SUN_LIFT = 4

/**
 * Brightness of dust without air over it: half the Moon's own reflection, which hardly dims towards
 * its edge, and half that of a matt surface. BodyMaterial draws with the same formula.
 *
 * `elevationSine` is the sun's height over the level horizon. When it is low the first half is
 * brighter than on the Moon, as an eye used to the dark would see it: level ground comes out about 1.7 times as bright at 10°.
 */
export function airlessBrightness(sunCosine: number, viewCosine: number, elevationSine: number): number {
  const sun = Math.min(1, Math.max(0, sunCosine))
  const view = Math.min(1, Math.max(0, viewCosine))
  const lifted = sun * (1 + LOW_SUN_LIFT * (1 - Math.min(1, Math.max(0, elevationSine))) ** 4)
  // Both are 0 where the ground is seen and lit edge on.
  return lifted / Math.max(lifted + view, 1e-4) + 0.5 * sun
}
