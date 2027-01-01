import { describe, expect, it } from 'vitest'
import earthManifest from '../../../public/data/bodies/earth/manifest.json'
import moonManifest from '../../../public/data/bodies/moon/manifest.json'
import sunManifest from '../../../public/data/bodies/sun/manifest.json'
import lakeShore from '../../../public/data/scenarios/lake-shore.json'
import mountainValley from '../../../public/data/scenarios/mountain-valley.json'
import riverBank from '../../../public/data/scenarios/river-bank.json'
import fullSolarSystem from '../../../public/data/scenarios/full-solar-system.json'
import innerSolarSystem from '../../../public/data/scenarios/inner-solar-system.json'
import moonLanding from '../../../public/data/scenarios/moon-landing.json'
import moonOrbit from '../../../public/data/scenarios/moon-orbit.json'
import sunEarthMoon from '../../../public/data/scenarios/sun-earth-moon.json'
import twoStageAscent from '../../../public/data/scenarios/two-stage-ascent.json'
import { toAbsolute } from '../../sim/coordinates'
import { jplEclipticToAppYUpVector } from '../../sim/ephemeris'
import { advanceTo } from '../../sim/integrator/adaptive'
import { nBodyDerivativesFromGMs } from '../../sim/integrator/derivatives'
import { toBodyFixed, type BodySpin } from '../../sim/terrain/bodyFrame'
import type { Vec3 } from '../../sim/terrain/cube'
import type { SectorPosition } from '../../sim/types'
import { rotationAxisFromAxialTilt } from '../../sim/vehicle/referenceFrame'

interface Scenario {
  coordinateFrame?: string
  bodies: Record<string, { position: unknown; velocity: number[]; rotationPhase: number }>
}

const scenarios: [string, Scenario][] = [
  ['full-solar-system', fullSolarSystem],
  ['inner-solar-system', innerSolarSystem],
  ['lake-shore', lakeShore],
  ['moon-landing', moonLanding],
  ['moon-orbit', moonOrbit],
  ['mountain-valley', mountainValley],
  ['river-bank', riverBank],
  ['sun-earth-moon', sunEarthMoon],
  ['two-stage-ascent', twoStageAscent],
]

const TWO_WEEKS = 14 * 86_400

const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

/** Where the Moon sees Earth, now and after `time` seconds of Sun-Earth-Moon gravity, in the app frame. */
function moonGeometry(scenario: Scenario, time = 0) {
  const app = (v: Vec3) => scenario.coordinateFrame === 'jpl-ecliptic' ? jplEclipticToAppYUpVector(v) : v
  const state = new Float64Array(['sun', 'earth', 'moon'].flatMap((id) => {
    const body = scenario.bodies[id]
    return [...app(toAbsolute(body.position as SectorPosition)), ...app(body.velocity as Vec3)]
  }))
  const gms = [sunManifest, earthManifest, moonManifest].map((m) => m.physics.gm)
  const y = time === 0 ? state : advanceTo(state, 0, time, nBodyDerivativesFromGMs(gms), 1e-9).y
  const at = (offset: number): Vec3 => [y[offset], y[offset + 1], y[offset + 2]]

  const toEarth = subtract(at(6), at(12))
  const normal = cross(toEarth, subtract(at(9), at(15)))
  const length = Math.hypot(...normal)
  return { toEarth, orbitNormal: normal.map((n) => n / length) as Vec3 }
}

/** Degrees; 0 is body-fixed +X and east is toward -Z. */
function earthLongitude(scenario: Scenario, time: number): number {
  const spin: BodySpin = {
    rotationPhase: scenario.bodies.moon.rotationPhase,
    angularVelocity: moonManifest.physics.angularVelocity,
    axialTilt: moonManifest.physics.axialTilt,
  }
  const [x, , z] = toBodyFixed(moonGeometry(scenario, time).toEarth, spin, time)
  return (Math.atan2(-z, x) * 180) / Math.PI
}

function orbitNormal(scenario: Scenario, id: string, parentId: string): Vec3 {
  const app = (v: Vec3) => scenario.coordinateFrame === 'jpl-ecliptic' ? jplEclipticToAppYUpVector(v) : v
  const [body, parent] = [scenario.bodies[id], scenario.bodies[parentId]]
  const position = subtract(toAbsolute(body.position as SectorPosition), toAbsolute(parent.position as SectorPosition))
  const normal = cross(app(position), app(subtract(body.velocity as Vec3, parent.velocity as Vec3)))
  const length = Math.hypot(...normal)
  return normal.map((n) => n / length) as Vec3
}

describe('Moon orientation', () => {
  it.each(scenarios)('%s: the near side faces Earth, and still does two weeks later', (_name, scenario) => {
    const { orbitNormal } = moonGeometry(scenario)
    expect(earthLongitude(scenario, 0)).toBeCloseTo(0, 1)
    // Spin and orbit differ in speed around an eccentric orbit, so Earth wanders a few degrees.
    expect(Math.abs(earthLongitude(scenario, TWO_WEEKS))).toBeLessThan(15)
    expect(dot(rotationAxisFromAxialTilt(moonManifest.physics.axialTilt), orbitNormal)).toBeGreaterThan(0.99)
  })
})

describe('Earth orientation', () => {
  it.each(scenarios)('%s: Earth spins the way it orbits and the way the Moon orbits it', (_name, scenario) => {
    const axis = rotationAxisFromAxialTilt(earthManifest.physics.axialTilt)
    expect(earthManifest.physics.angularVelocity).toBeGreaterThan(0)
    expect(dot(axis, orbitNormal(scenario, 'earth', 'sun'))).toBeCloseTo(Math.cos((23.44 * Math.PI) / 180), 3)
    expect(dot(axis, orbitNormal(scenario, 'moon', 'earth'))).toBeGreaterThan(0.9)
  })
})
