import { partDefsFor } from '../../data/partCatalog'
import { craftOf } from '../../data/__fixtures__/craftOf'
/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import moonManifest from '../../../public/data/bodies/moon/manifest.json'
import moonLanding from '../../../public/data/scenarios/moon-landing.json'
import ascent from '../../../public/data/scenarios/two-stage-ascent.json'
import { evaluateCurve } from '../curves'
import { fromBodyFixed, toBodyFixed } from '../terrain/bodyFrame'
import { HeldGround } from '../terrain/contact'
import { faceToDirection, tileAt, tileKey, tileParent } from '../terrain/cube'
import type { TileId } from '../terrain/cube'
import { openGround } from '../terrain/ground'
import type { Ground } from '../terrain/ground'
import type { TerrainTile } from '../terrain/messages'
import { FINEST_LEVEL } from '../terrain/select'
import { buildTile, pointSpacing, TILE_SEGMENTS, tilePoint } from '../terrain/tile'
import { meetGround } from '../vehicle/terrainContact'
import type { Footing, GroundState } from '../vehicle/terrainContact'
import type { TrajectoryCurve, VehicleAero, VehicleInit, VehicleWorkerInbound, VehicleWorkerOutbound } from '../types'

type Vec3 = [number, number, number]
type Controls = Extract<VehicleWorkerOutbound, { type: 'vehicle-controls' }>
type Trajectories = Extract<VehicleWorkerOutbound, { type: 'vehicle-trajectories' }>

let posted: VehicleWorkerOutbound[] = []

function send(message: VehicleWorkerInbound): void {
  const handler = globalThis.onmessage as unknown as (event: { data: VehicleWorkerInbound }) => void
  handler({ data: message })
}

const lastControls = () => posted.filter((m): m is Controls => m.type === 'vehicle-controls' && !m.id.includes(':dropped')).at(-1)!
const lastCurve = () => posted.filter((m): m is Trajectories => m.type === 'vehicle-trajectories').at(-1)!.curves[0]

beforeEach(async () => {
  posted = []
  vi.resetModules()
  vi.stubGlobal('onmessage', null)
  vi.stubGlobal('postMessage', (message: VehicleWorkerOutbound) => posted.push(message))
  await import('../vehicle/worker')
})

const earthCurve: TrajectoryCurve = { id: 'earth', parentId: '', p0: [0, 0, 0], v0: [0, 0, 0], t0: 0, p1: [0, 0, 0], v1: [0, 0, 0], t1: 0 }

/** `launchFromEarth` as it ran before there was any terrain contact; since the stage, from the new centre of mass, 7.6 m higher. */
const EARTH_BEFORE = [
  ['landed', -6371008.610741888, 0.006181857614720898, 426.2359778525849, 0.028516223987525256, 0.012363715318463482, 426.2359770971063, -1.0255430553345026e-05, -0.7070831271345066, 1.0255430553345027e-05, 0.7071304342986091],
  ['flying', -6371008.568259566, 0.01854557311134189, 852.4719606244436, 0.05703244967775889, 0.01236371555886402, 426.23598443095165, -1.0255430553345026e-05, -0.7070831271345066, 1.0255430553345027e-05, 0.7071304342986091],
  ['flying', -6371253.955915944, 0.14217883843419749, 5114.705916592391, -50.65119556010344, 0.012362621401927417, 426.1999598974639, -1.0255430553345026e-05, -0.7070831271345066, 1.0255430553345027e-05, 0.7071304342986091],
  ['flying', -6372027.812226643, 0.2657916506906532, 9376.25269056256, -104.59890293161689, 0.012359625666757504, 426.0984862681338, -1.0255430553345026e-05, -0.7070831271345066, 1.0255430553345027e-05, 0.7071304342986091],
  ['crashed', -6333537.894758529, 16229.23591416389, 689730.9380341825, 46.14468038136183, 20.006845644999313, 423.25833690334207, -0.016051279751855486, -0.6689331252936503, 0.01605127975185548, 0.7429758991525397],
]

/** Sits on the pad, climbs, stages, then coasts at warp until it is down again. */
function launchFromEarth(): unknown[] {
  const craft = craftOf(ascent)
  send({
    type: 'init',
    bodyCurves: [earthCurve],
    bodyGMs: [['earth', 3.986e14]],
    bodySurfaces: [['earth', 6_371_000, 7.292e-5, 23.44, { loadRadiusMultiplier: 1, model: 'exponential', surfaceDensity: 1.225, scaleHeight: 8500, maxAltitude: 140_000 }]],
    vehicles: [{
      id: 'craft', parentId: 'earth', position: { sector: [0, 0, 0], local: [-6_371_000, 0, 0] }, velocity: [0, 0, 465],
      aero: craft.aero as VehicleAero,
      resources: { ...craft.resources, mass: craft.resources.dryMass + craft.resources.fuelMass },
      // Nor were there strakes.
      parts: (craft.parts).filter(({ defId }) => defId !== 'strake'),
      // Without the meshes there are no engine bells, which the clearance did not count then.
      partDefs: partDefsFor(craft.parts).map(([id, def]) => [id, { ...def, meshId: undefined }]),
    }],
  })
  const seen: unknown[] = []
  const note = () => seen.push([lastControls().surfaceState, ...lastCurve().p1, ...lastCurve().v1, ...lastControls().orientation])
  let time = 0
  const fly = (seconds: number, step: number) => {
    for (const end = time + seconds; time < end - 1e-9;) send({ type: 'advance', targetTime: time += step, bodyCurves: [earthCurve] })
    note()
  }
  fly(1, 0.0625)
  send({ type: 'set-throttle', id: 'craft', value: 0.02 })
  fly(1, 0.0625)
  send({ type: 'set-throttle', id: 'craft', value: 1 })
  fly(10, 0.0625)
  send({ type: 'stage', id: 'craft' })
  fly(10, 0.0625)
  send({ type: 'set-warp', rate: 100 })
  fly(1600, 25)
  return seen
}


it('leaves Earth launches as they were', () => {
  // Close, not equal, as other machines round sines their own way.
  expect(launchFromEarth()).toEqual(EARTH_BEFORE.map((row) =>
    row.map((value) => typeof value === 'number' ? expect.closeTo(value, 4) : value)))
})

describe('on ground with relief', () => {
  const { radius: RADIUS, gm: MOON_GM, axialTilt, angularVelocity } = moonManifest.physics
  const spin = { rotationPhase: moonLanding.bodies.moon.rotationPhase, axialTilt, angularVelocity }
  const [LOWEST, HIGHEST] = [-9000, 11_000]
  const STEP = 1 / 64
  /** Off any axis, so that a wrong sign anywhere shows. */
  const PLACE = faceToDirection('nz', 0.31, -0.42)

  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const plus = (a: Vec3, b: Vec3, scale = 1) => a.map((value, k) => value + b[k] * scale) as Vec3
  const size = (a: Vec3) => Math.hypot(...a)
  const unit = (a: Vec3) => a.map((value) => value / size(a)) as Vec3
  const up = unit(PLACE)
  /** Downhill on the slopes below. */
  const DOWNHILL = unit(plus([0.3, 1, 0.2], up, -dot([0.3, 1, 0.2], up)))
  const at = (direction: Vec3, height: number) => unit(direction).map((value) => value * (RADIUS + height)) as Vec3
  const altitude = (point: Vec3) => size(point) - RADIUS
  const downhillOf = (direction: Vec3) => RADIUS * dot(direction, DOWNHILL)

  const flat = (height: number) => () => height
  const slope = (degrees: number, height = -2000) => (direction: Vec3) => height - Math.tan(degrees * Math.PI / 180) * downhillOf(direction)

  /** Hand-made tiles around a place, and all their parents. */
  function tilesOf(height: (direction: Vec3) => number, tilesWide = 5, place = PLACE): TerrainTile[] {
    const ground: Ground = {
      bodyId: 'moon', version: 'made', radius: RADIUS, lowest: LOWEST, highest: HIGHEST, height,
      prepare: async () => {}, missing: () => [], fetch: async () => {},
      models: [], detailBound: () => 0, largestOmitted: () => 0, range: () => ({ min: LOWEST, max: HIGHEST }),
    }
    const built = new Map<string, TerrainTile>()
    const build = (id: TileId): TerrainTile => {
      const key = tileKey(id, '')
      const above = tileParent(id)
      const tile = built.get(key) ?? buildTile(ground, id, above && build(above))
      built.set(key, tile)
      return tile
    }
    const middle = tileAt('moon', place, FINEST_LEVEL)
    const half = Math.floor(tilesWide / 2)
    for (let i = -half; i <= half; i++) {
      for (let j = -half; j <= half; j++) build({ ...middle, x: middle.x + i, y: middle.y + j })
    }
    return [...built.values()]
  }

  /** The drawn ground, read from the same tiles. */
  function drawn(tiles: TerrainTile[]): HeldGround {
    const held = new HeldGround('moon', RADIUS, LOWEST, HIGHEST)
    for (const tile of tiles) held.add(tile)
    return held
  }

  const moonStart: Vec3 = [149_932 * 1e6 + 900_165, 0, 192 * 1e6 + 200_000]
  const moonVelocity: Vec3 = [-511, 0, 30_668.078]
  const moonAt = (time: number) => plus(moonStart, moonVelocity, time)
  const moonCurve = (from: number, to: number): TrajectoryCurve =>
    ({ id: 'moon', parentId: '', p0: moonAt(from), v0: moonVelocity, t0: from, p1: moonAt(to), v1: moonVelocity, t1: to })

  const overGround = (velocity: Vec3, point: Vec3): Vec3 =>
    plus(velocity, [angularVelocity * point[2], 0, -angularVelocity * point[0]])

  let time = 0
  /** Starts at a body-fixed point with a velocity over the ground. */
  function start(position: Vec3, velocity: Vec3, tiles: TerrainTile[], highest = HIGHEST): void {
    time = 0
    const craft = craftOf(moonLanding)
    send({
      type: 'init',
      bodyCurves: [moonCurve(0, 0)],
      bodyGMs: [['moon', MOON_GM]],
      bodySurfaces: [['moon', RADIUS, angularVelocity, axialTilt]],
      bodyGround: [['moon', spin.rotationPhase, axialTilt, highest === HIGHEST ? LOWEST : highest, highest]],
      vehicles: [{
        id: 'craft', parentId: 'moon',
        position: { sector: [0, 0, 0], local: plus(moonStart, fromBodyFixed(position, spin, 0)) },
        velocity: plus(moonVelocity, fromBodyFixed(overGround(velocity, position), spin, 0)),
        resources: { ...craft.resources, mass: 33_000 },
        parts: craft.parts,
        partDefs: partDefsFor(craft.parts),
        groundTiles: tiles,
      }],
    })
  }

  function advance(step = STEP): void {
    const from = time
    send({ type: 'advance', targetTime: time += step, bodyCurves: [moonCurve(from, time)] })
  }
  function fly(seconds: number, step = STEP, each: () => void = () => {}): void {
    for (const end = time + seconds; time < end - 1e-9;) {
      advance(step)
      each()
    }
  }

  const surfaceState = () => lastControls().surfaceState
  const clearance = () => lastControls().groundClearance!
  /** Where the craft's centre is over the turning ground, and how fast. */
  const centre = () => toBodyFixed(plus(lastCurve().p1, moonAt(time), -1), spin, time)
  const speed = () => {
    const relative = toBodyFixed(plus(lastCurve().v1, moonVelocity, -1), spin, time)
    return plus(relative, overGround([0, 0, 0], centre()), -1)
  }
  const nose = (): Vec3 => {
    const [x, y, z, w] = lastControls().orientation
    return toBodyFixed([2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)], spin, time)
  }
  const tilt = (a: Vec3, b: Vec3) => Math.acos(Math.min(1, dot(unit(a), unit(b)))) * 180 / Math.PI
  /** Where the craft touches, if it stands square to the ground there. */
  const base = (held: HeldGround) => {
    let point = centre()
    for (let i = 0; i < 20; i++) point = plus(centre(), held.normal(point)!, -clearance())
    return point
  }
  const expectStanding = (tiles: TerrainTile[]) => {
    const point = base(drawn(tiles))
    expect(Math.abs(altitude(point) - drawn(tiles).height(point)!)).toBeLessThan(0.001)
    expect(size(speed())).toBeLessThan(1e-4)
  }
  /** A wreck stays where it hit: its clearance above the ground, or square to a slope and so a little higher. */
  const expectWreck = (tiles: TerrainTile[]) => {
    expect(surfaceState()).toBe('crashed')
    const gap = altitude(centre()) - drawn(tiles).height(centre())!
    expect(gap).toBeGreaterThan(clearance() - 0.001)
    expect(gap).toBeLessThan(clearance() / Math.cos(Math.PI / 6))
    expect(size(speed())).toBeLessThan(1e-4)
  }
  const throttle = (value: number) => send({ type: 'set-throttle', id: 'craft', value })
  const above = (metres: number, height = -2000) => at(PLACE, height + 6.4 + metres)
  const falling = (rate: number) => up.map((value) => -value * rate) as Vec3

  /** The craft is drawn up to two steps after its latest curve ends; how far off its place that puts it. */
  const drawnOff = (step: number) => Math.max(...[1, 2].map((late) => {
    const t = time + late * step
    return size(plus(toBodyFixed(plus(evaluateCurve(lastCurve(), t) as Vec3, moonAt(t), -1), spin, t), centre(), -1))
  }))

  describe.each([1, 10])('drawn late at %ix', (warp) => {
    const step = warp / 60

    it.each([['a landing', 8, 'landed'], ['a crash', 2500, 'crashed']] as const)('%s leaves the craft in its place', (_, rate, state) => {
      start(above(rate * 5.5 * step), falling(rate), tilesOf(flat(-2000)))
      if (warp > 1) send({ type: 'set-warp', rate: warp })
      while (surfaceState() === 'flying') advance(step)
      expect(surfaceState()).toBe(state)
      expect(drawnOff(step)).toBeLessThan(0.01)
    })

    it('staging on the ground leaves the craft in its place', () => {
      start(above(2), falling(1), tilesOf(slope(10)))
      fly(6)
      if (warp > 1) send({ type: 'set-warp', rate: warp })
      send({ type: 'stage', id: 'craft' })
      advance(step)
      expect(surfaceState()).toBe('landed')
      expect(drawnOff(step)).toBeLessThan(0.01)
    })
  })

  it('a touchdown under power, drawn late, leaves the craft in its place', () => {
    start(above(1), falling(8), tilesOf(flat(-2000)))
    throttle(0.02)
    while (Math.abs(dot(speed(), up)) > 0.01) advance(1 / 60)
    expect(surfaceState()).toBe('flying')
    expect(lastControls().heldUp).toBe(true)
    expect(drawnOff(1 / 60)).toBeLessThan(0.01)
  })

  it('lands on ground 2 km below the reference sphere at the drawn height', () => {
    const tiles = tilesOf(flat(-2000))
    start(above(20), falling(3), tiles)
    fly(1)
    expect(surfaceState()).toBe('flying')
    fly(10)
    expect(surfaceState()).toBe('landed')
    expectStanding(tiles)
    // Where the renderer puts that ground, and the craft on it.
    const ground = plus(moonAt(time), fromBodyFixed(at(PLACE, -2000), spin, time))
    expect(Math.abs(size(plus(lastCurve().p1, ground, -1)) - clearance())).toBeLessThan(0.001)
  })

  it('crashes on the same ground at 50 m/s', () => {
    const tiles = tilesOf(flat(-2000))
    start(above(200), falling(50), tiles)
    fly(6)
    expectWreck(tiles)
  })

  it('measures sideways speed over the turning ground', () => {
    const tiles = tilesOf(flat(-2000))
    for (const [rate, state] of [[8, 'landed'], [12, 'crashed'], [-8, 'landed'], [-12, 'crashed']] as const) {
      start(above(2), plus(falling(1), DOWNHILL, rate), tiles)
      fly(4)
      expect(surfaceState()).toBe(state)
    }
  })

  it('crashes on a 20° slope, settles on a 10° one', () => {
    for (const [degrees, state] of [[20, 'crashed'], [16, 'crashed'], [14, 'landed'], [10, 'landed']] as const) {
      const tiles = tilesOf(slope(degrees))
      start(above(3), falling(1), tiles)
      let jump = 0
      let before = centre()
      fly(6, STEP, () => {
        jump = Math.max(jump, size(plus(centre(), before, -1)))
        before = centre()
      })
      expect(surfaceState()).toBe(state)
      if (state === 'landed') expectStanding(tiles)
      else expectWreck(tiles)
      // It falls up to 0.06 m a frame here.
      expect(jump).toBeLessThan(0.08)
    }
  })

  it.each([1, 100])('turns square to the slope in one second of flight time at %ix', (warp) => {
    const tiles = tilesOf(slope(12))
    start(above(1), falling(2), tiles)
    if (warp > 1) send({ type: 'set-warp', rate: warp })
    while (surfaceState() !== 'landed') advance()
    const normal = drawn(tiles).normal(PLACE)!
    expect(tilt(nose(), normal)).toBeCloseTo(12, 1)
    let last = 12
    fly(0.5, STEP, () => {
      expect(tilt(nose(), normal)).toBeLessThan(last)
      expect(last - tilt(nose(), normal)).toBeLessThan(0.3)
      last = tilt(nose(), normal)
    })
    expect(last).toBeCloseTo(6, 0)
    fly(0.6)
    expect(tilt(nose(), normal)).toBeLessThan(0.01)
    fly(100, 1)
    expect(tilt(nose(), normal)).toBeLessThan(0.01)
  })

  it('leaves a crashed craft as it fell', () => {
    start(above(20), falling(30), tilesOf(slope(20)))
    const before = nose()
    fly(5)
    expect(surfaceState()).toBe('crashed')
    expect(tilt(nose(), before)).toBeLessThan(0.01)
  })

  it('stays on its spot for a day at 1000x warp', () => {
    const tiles = tilesOf(slope(10))
    start(above(2), falling(1), tiles)
    fly(6)
    expect(surfaceState()).toBe('landed')
    const spot = centre()
    send({ type: 'set-warp', rate: 1000 })
    let drift = 0
    fly(86_400, 1000 / 60, () => { drift = Math.max(drift, size(plus(centre(), spot, -1))) })
    expect(surfaceState()).toBe('landed')
    expect(drift).toBeLessThan(0.01)
    // Turned with the ground as well.
    expect(tilt(nose(), drawn(tiles).normal(PLACE)!)).toBeLessThan(0.01)
  })

  it.each([0, 14.9])('takes off again on %f°, also after staging, without a jump over 0.5 m or a second contact', (degrees) => {
    const tiles = tilesOf(slope(degrees))
    start(above(2), falling(1), tiles)
    fly(6)
    expect(surfaceState()).toBe('landed')
    let before = centre()
    let height = altitude(before)
    throttle(1)
    fly(0.5, STEP, () => {
      expect(surfaceState()).toBe('flying')
      expect(size(plus(centre(), before, -1))).toBeLessThan(0.5)
      expect(altitude(centre())).toBeGreaterThan(height)
      before = centre()
      height = altitude(before)
    })
    // The craft stays where it is; its centre of mass moves up in it.
    const along = (centerOfMass: Vec3) => dot(centerOfMass, [0, 0, 1])
    const old = along(lastControls().centerOfMass!)
    send({ type: 'stage', id: 'craft' })
    before = plus(before, nose(), along(lastControls().centerOfMass!) - old)
    fly(0.5, STEP, () => {
      expect(surfaceState()).toBe('flying')
      expect(size(plus(centre(), before, -1))).toBeLessThan(0.5)
      before = centre()
    })
  })

  it('stays up on the stage that it drops on the ground', () => {
    const tiles = tilesOf(slope(10))
    start(above(2), falling(1), tiles)
    fly(6)
    const foot = base(drawn(tiles))
    const whole = clearance()
    send({ type: 'stage', id: 'craft' })
    advance()
    expect(clearance()).toBeGreaterThan(whole + 1)
    expect(size(plus(base(drawn(tiles)), foot, -1))).toBeLessThan(0.001)
    expect(surfaceState()).toBe('landed')
  })

  it('takes off the moment a ramped throttle beats gravity, from bumpy ground', () => {
    const tiles = tilesOf((direction) => -2000 + 0.3 * Math.sin(downhillOf(direction) / 3))
    start(above(3), falling(1), tiles)
    fly(6)
    expect(surfaceState()).toBe('landed')
    let before = centre()
    for (let i = 1; i <= 128; i++) {
      throttle(i / 128)
      advance()
      expect(surfaceState()).toBe('flying')
      expect(size(plus(centre(), before, -1))).toBeLessThan(0.5)
      before = centre()
    }
    expect(altitude(centre())).toBeGreaterThan(-1990)
  })

  it('rests under too little power without sinking, creeping or changing state', () => {
    const tiles = tilesOf(flat(-2000))
    start(above(1), falling(1), tiles)
    throttle(0.02)
    fly(4)
    const spot = centre()
    fly(20, STEP, () => {
      expect(surfaceState()).toBe('flying')
      expect(size(plus(centre(), spot, -1))).toBeLessThan(0.005)
    })
    throttle(0)
    advance()
    expect(surfaceState()).toBe('landed')
    expect(size(plus(centre(), spot, -1))).toBeLessThan(0.005)
  })

  it('stays on bumps with tighter curves than its own height under too little power', () => {
    const tiles = tilesOf((direction) => -2000 + downhillOf(direction) ** 2 / 6)
    start(above(1), falling(1), tiles)
    throttle(0.02)
    fly(4)
    let before = centre()
    fly(20, STEP, () => {
      expect(surfaceState()).toBe('flying')
      expect(size(plus(centre(), before, -1))).toBeLessThan(0.01)
      expect(Math.abs(downhillOf(unit(centre())))).toBeLessThan(0.1)
      before = centre()
    })
  })

  it('slides down a slope under too little power, along the ground', () => {
    const tiles = tilesOf(slope(10))
    start(above(1), falling(1), tiles)
    fly(4)
    const from = centre()
    throttle(0.02)
    fly(3)
    expect(surfaceState()).toBe('flying')
    expect(downhillOf(unit(centre())) - downhillOf(unit(from))).toBeGreaterThan(0.5)
    const point = base(drawn(tiles))
    expect(Math.abs(altitude(point) - drawn(tiles).height(point)!)).toBeLessThan(0.005)
    throttle(0)
    advance()
    expect(surfaceState()).toBe('landed')
  })

  it('crashes a craft that would be through a ridge and out again within a step', () => {
    const tiles = tilesOf((direction) => -2000 + 20 * Math.exp(-((downhillOf(direction) / 5) ** 2)))
    start(plus(above(8), DOWNHILL, -40), DOWNHILL.map((value) => value * 200) as Vec3, tiles)
    fly(0.4, 0.4)
    expect(surfaceState()).toBe('crashed')
  })

  it('lands in one long step where it does in short ones', () => {
    const tiles = tilesOf(slope(8))
    const places = [STEP, 8].map((step) => {
      start(above(12), falling(1), tiles)
      fly(8, step)
      expect(surfaceState()).toBe('landed')
      return centre()
    })
    expect(size(plus(places[0], places[1], -1))).toBeLessThan(0.05)
  })

  it('does not take a high path over one long step for contact', () => {
    // The straight line across this arc dips 20 m, to under the ground.
    start(above(10), DOWNHILL.map((value) => value * 1690) as Vec3, tilesOf(flat(-2000), 3))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    fly(10, 10)
    expect(surfaceState()).toBe('flying')
    // Low all the way, over ground that was not sent.
    expect(errors).toHaveBeenCalledTimes(1)
    errors.mockRestore()
  })

  it('starts a landed scenario on the terrain', () => {
    const tiles = tilesOf(slope(10, 3000))
    for (const height of [0, 4]) {
      start(at(PLACE, height), [0, 0, 0], tiles)
      expect(surfaceState()).toBe('landed')
      expectStanding(tiles)
      expect(tilt(nose(), drawn(tiles).normal(PLACE)!)).toBeLessThan(0.01)
    }
    const low = tilesOf(flat(-2000))
    start(at(PLACE, 0), [0, 0, 0], low)
    expectStanding(low)
    advance()
    expect(surfaceState()).toBe('landed')
    expectStanding(low)
  })

  it('places a start in the ground on it, and leaves one over low ground in flight', () => {
    const tiles = tilesOf(flat(-2000))
    start(at(PLACE, -2100), [0, 0, 0], tiles)
    expect(surfaceState()).toBe('landed')
    expectStanding(tiles)
    start(at(PLACE, -2100), falling(500), tiles)
    expect(surfaceState()).toBe('crashed')
    expectStanding(tiles)
    start(at(PLACE, -1500), [0, 0, 0], tiles)
    expect(surfaceState()).toBe('flying')
  })

  it.each([[0, 2], [0, 100], [0.001, 20]])('puts a craft that ground arrives over on top of it, and at throttle %d lets it climb on at %d m/s', (power, rate) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const tiles of [tilesOf(flat(-2000)), tilesOf(slope(20))]) {
      start(at(PLACE, -2050), falling(-rate), [])
      throttle(power)
      advance()
      send({ type: 'ground', id: 'craft', tiles })
      const before = speed()
      advance()
      expect(surfaceState()).toBe('flying')
      expect(altitude(centre()) - drawn(tiles).height(centre())!).toBeGreaterThan(clearance() - 0.001)
      expect(size(plus(speed(), before, -1))).toBeLessThan(0.1)
    }
    errors.mockRestore()
  })

  it('wrecks one that ground arrives over while it sinks or crosses fast', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const tiles = tilesOf(flat(-2000))
    for (const velocity of [falling(20), plus(falling(1), DOWNHILL, 100)]) {
      start(at(PLACE, -2050), velocity, [])
      advance()
      send({ type: 'ground', id: 'craft', tiles })
      advance()
      expectWreck(tiles)
    }
    errors.mockRestore()
  })

  it.each([5, 300, 1600, -1600])('wrecks one that fell below all ground, moving up at %d m/s, and puts it on the ground that comes', (rate) => {
    start(at(PLACE, -200_000), falling(-rate), [])
    advance()
    expect(surfaceState()).toBe('crashed')
    const coarse = tilesOf(slope(10)).filter(({ id }) => id.lod < 12)
    send({ type: 'ground', id: 'craft', tiles: coarse })
    advance()
    const tiles = tilesOf(slope(10))
    send({ type: 'ground', id: 'craft', tiles })
    advance()
    expectWreck(tiles)
  })

  it('never takes a craft on the very lowest ground for one that fell through', () => {
    const tiles = tilesOf(flat(LOWEST))
    start(above(2, LOWEST), falling(1), tiles)
    fly(6)
    expect(surfaceState()).toBe('landed')
    expectStanding(tiles)
    // Too little power to lift off, then enough.
    throttle(0.01)
    fly(1, STEP, () => { expect(surfaceState()).toBe('flying') })
    throttle(1)
    fly(2, STEP, () => { expect(surfaceState()).toBe('flying') })
    expect(altitude(centre())).toBeGreaterThan(LOWEST + clearance())
  })

  it('says that ground is missing only for the craft that the clock waits for', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const [playerId, times] of [['another', 0], ['craft', 1]] as const) {
      start(at(PLACE, -2050), falling(1), [])
      send({ type: 'advance', targetTime: STEP, bodyCurves: [moonCurve(0, STEP)], playerId })
      expect(errors).toHaveBeenCalledTimes(times)
    }
    errors.mockRestore()
  })

  it('does not sink on through ever thicker air once it is below all ground', () => {
    const density = vi.fn(() => 1.225)
    const rocket = craftOf(ascent)
    send({
      type: 'init', bodyCurves: [earthCurve], bodyGMs: [['earth', 3.986e14]],
      bodySurfaces: [['earth', 6_371_000, 7.292e-5, 23.44, { loadRadiusMultiplier: 1, model: 'exponential', get surfaceDensity() { return density() }, scaleHeight: 8500, maxAltitude: 140_000 }]],
      bodyGround: [['earth', 0, 23.44, -11_000, 9000]],
      vehicles: [{
        id: 'craft', parentId: 'earth', position: { sector: [0, 0, 0], local: [-6_391_000, 0, 0] }, velocity: [0, 0, 2000],
        aero: rocket.aero as VehicleAero, resources: { ...rocket.resources, mass: 1e5 },
        parts: rocket.parts, partDefs: partDefsFor(rocket.parts),
      }],
    })
    send({ type: 'set-warp', rate: 100_000 })
    // One frame.
    send({ type: 'advance', targetTime: 1666, bodyCurves: [earthCurve] })
    expect(surfaceState()).toBe('crashed')
    expect(density.mock.calls.length).toBeLessThan(20_000)
  })

  it('lets a craft that starts in the ground climb out of it', () => {
    start(at(PLACE, -2050), falling(-20), tilesOf(flat(-2000)))
    advance()
    expect(surfaceState()).toBe('flying')
    expect(size(speed())).toBeGreaterThan(19)
    expect(altitude(centre()) + 2000).toBeGreaterThan(clearance() - 0.001)
  })

  it('puts it on top under full power too, and lets it lift off from there', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const tiles = tilesOf(flat(-2000))
    start(at(PLACE, -2050), falling(-2), [])
    throttle(1)
    advance()
    send({ type: 'ground', id: 'craft', tiles })
    advance()
    expect(surfaceState()).toBe('flying')
    expect(altitude(centre()) + 2000 - clearance()).toBeGreaterThan(-0.001)
    expect(altitude(centre()) + 2000 - clearance()).toBeLessThan(0.1)
    fly(2)
    expect(surfaceState()).toBe('flying')
    expect(altitude(centre())).toBeGreaterThan(-1980)
    errors.mockRestore()
  })

  it('takes off from finer ground that came in high over the ground it landed on', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    start(above(2, -2030), falling(1), tilesOf(flat(-2030)))
    fly(6)
    expect(surfaceState()).toBe('landed')
    send({ type: 'ground', id: 'craft', tiles: tilesOf(flat(-2000)) })
    throttle(1)
    fly(2, STEP, () => {
      expect(surfaceState()).toBe('flying')
      expect(altitude(centre()) + 2000 - clearance()).toBeGreaterThan(-0.001)
    })
    errors.mockRestore()
  })

  it('lets a craft go that is lower than its clearance but on its way up', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    start(at(PLACE, -1000), [0, 0, 0], [])
    start(at(PLACE, -2000 + clearance() - 0.5), falling(-3), [])
    advance()
    send({ type: 'ground', id: 'craft', tiles: tilesOf(flat(-2000)) })
    fly(1.5)
    expect(surfaceState()).toBe('flying')
    expect(altitude(centre())).toBeGreaterThan(-1998)
    fly(4)
    expect(surfaceState()).toBe('landed')
    errors.mockRestore()
  })

  it('fails where it slides onto steep ground under too little power, at any frame rate', () => {
    const steepen = Math.tan(20 * Math.PI / 180) - Math.tan(5 * Math.PI / 180)
    const tiles = tilesOf((direction) => {
      const x = downhillOf(direction)
      return -2000 - Math.tan(5 * Math.PI / 180) * x - steepen * Math.log1p(Math.exp(x - 8))
    })
    const places = [30, 60, 144].map((rate) => {
      start(above(1), falling(1), tiles)
      throttle(0.02)
      let before = centre()
      while (surfaceState() !== 'crashed' && time < 30) {
        before = centre()
        advance(1 / rate)
      }
      expect(surfaceState()).toBe('crashed')
      // It stays where it was, too.
      expect(size(plus(centre(), before, -1))).toBeLessThan(0.15)
      return downhillOf(unit(centre()))
    })
    expect(Math.max(...places) - Math.min(...places)).toBeLessThan(0.15)
  })

  it('rests and slides on gentle bumps under too little power at any frame rate', () => {
    const tiles = tilesOf((direction) => -2000 + 0.1 * Math.sin(downhillOf(direction) * 1.3))
    for (const rate of [30, 60, 144]) {
      start(above(1), falling(1), tiles)
      throttle(0.02)
      fly(15, 1 / rate, () => expect(surfaceState()).toBe('flying'))
      expect(Math.abs(altitude(centre()) + 2000 - clearance())).toBeLessThan(0.2)
    }
  })

  /** Lands, then gives too little power to lift. How far it has come every sixth of a second, up to a crash. */
  function creep(position: Vec3, tiles: TerrainTile[], rate: number, seconds: number): number[] {
    const heading = unit(position).map((value) => -value) as Vec3
    start(position, heading, tiles)
    fly(6)
    if (surfaceState() !== 'landed') return []
    const from = centre()
    throttle(0.001)
    const path: number[] = []
    for (let n = 0; n < seconds * 6 && surfaceState() !== 'crashed'; n++) {
      fly(1 / 6, 1 / rate)
      path.push(size(plus(centre(), from, -1)))
    }
    return path
  }
  /** Within 5 cm: a crash is only seen at the end of a step, and the craft moves at up to 1 m/s. */
  const expectSamePath = (path: number[], other: number[], what: unknown) => {
    expect([what, path.length]).toEqual([what, other.length])
    path.forEach((distance, n) => expect(Math.abs(distance - other[n]), `${what} at ${(n + 1) / 6} s`).toBeLessThan(0.05))
  }

  it.each([[8, 0.25, 1], [16, 0.35, 4]])('goes as far in a time on %d m waves at any frame rate', (wave, steepest, seconds) => {
    const k = 2 * Math.PI / wave
    let landings = 0
    for (let phase = 0.13; phase < wave; phase += wave / 8) {
      const tiles = tilesOf((direction) => -2000 + steepest / k * Math.sin(k * (downhillOf(direction) - phase)), 3)
      const [at30, at60, at144] = [30, 60, 144].map((rate) => creep(above(2), tiles, rate, seconds))
      if (at30.length > 0) landings++
      expectSamePath(at60, at30, phase)
      expectSamePath(at144, at30, phase)
    }
    expect(landings).toBeGreaterThan(2)
  })

  it('does not move a craft that has not moved, however often its footing is found again', () => {
    const k = 2 * Math.PI / 8
    for (let phase = 0; phase < 8; phase++) {
      const relief = { held: drawn(tilesOf((direction) => -2000 + 0.25 / k * Math.sin(k * (downhillOf(direction) - phase)), 3)), radius: RADIUS, lowest: LOWEST, spin }
      const craft = { startTime: 0, endTime: 1 / 144, clearance: 3, thrustProducing: true, speedThreshold: 10 }
      const settle = (state: GroundState, footing: Footing | null) => {
        const outcome = meetGround(relief, { ...craft, start: state, end: state, footing })
        if (outcome.type !== 'flying' || !outcome.held) throw new Error(outcome.type)
        return { footing: outcome.footing, position: outcome.held.position }
      }
      const sinking = unit(PLACE).map((value) => value * -0.01) as Vec3
      const height = relief.held.height(PLACE)!
      const first = settle({ position: at(PLACE, height + 3 - 1e-6), velocity: sinking }, null)
      let now = first
      for (let n = 0; n < 1000; n++) now = settle({ position: now.position, velocity: sinking }, now.footing)
      expect(size(plus(now.position, first.position, -1))).toBeLessThan(1e-3)
    }
  })

  it('goes as far in a time on generated ground at any frame rate', async () => {
    const ground = await openGround('moon', moonManifest as never, async (path) => new Uint8Array(await readFile(`public${path}`)).buffer)
    let landings = 0
    for (let n = 0; n < 12; n++) {
      const spread = (seed: number) => Math.sin(seed * 12.9898) * 0.8
      const place = faceToDirection((['px', 'nx', 'py', 'ny', 'pz', 'nz'] as const)[n % 6], spread(n + 1), spread(n + 1.5))
      const built = new Map<string, TerrainTile>()
      const build = async (id: TileId): Promise<TerrainTile> => {
        const key = tileKey(id, '')
        const known = built.get(key)
        if (known) return known
        const parent = tileParent(id)
        const from = parent ? await build(parent) : undefined
        await ground.prepare(id, 2 * pointSpacing(RADIUS, id.lod))
        const tile = buildTile(ground, id, from ?? null)
        built.set(key, tile)
        return tile
      }
      const middle = tileAt('moon', place, FINEST_LEVEL)
      const half = TILE_SEGMENTS / 2
      for (const i of [-1, 0, 1]) {
        for (const j of [-1, 0, 1]) {
          await build(tileAt('moon', tilePoint(middle, half + (half + 1) * i, half + (half + 1) * j), FINEST_LEVEL))
        }
      }
      const tiles = [...built.values()]
      const over = at(place, drawn(tiles).height(place)! + 6)
      const [at30, at60, at144] = [30, 60, 144].map((rate) => creep(over, tiles, rate, 2))
      if (at30.length > 0) landings++
      expectSamePath(at60, at30, n)
      expectSamePath(at144, at30, n)
    }
    expect(landings).toBeGreaterThan(3)
  }, 60_000)

  it('is not wrecked by a small steep facet, or by a hollow tighter than its clearance', () => {
    const shapes = [
      // Half a metre high and drawn at over 20° over one or two cells.
      (x: number) => 0.5 * Math.exp(-(x ** 2)),
      (x: number) => x ** 2 / 6,
      // Just wider than its clearance: square to it, the foot would be on a steep spot well aside.
      (x: number) => x ** 2 / 17.5,
    ]
    for (const [n, shape] of shapes.entries()) {
      for (let offset = -4; offset <= 4; offset += 0.5) {
        if (n > 0 && Math.abs(offset) > n / 2) continue
        for (const power of [0, 0.02]) {
          start(above(1), falling(1), tilesOf((direction) => -2000 + shape(downhillOf(direction) - offset)))
          throttle(power)
          fly(5)
          expect([offset, surfaceState()]).toEqual([offset, power ? 'flying' : 'landed'])
        }
      }
    }
  })

  it.each([['landed', 1], ['crashed', 30]] as const)('is not turned by controls or holds once %s, but steers again in flight', (state, rate) => {
    const tiles = tilesOf(slope(12))
    start(above(2), falling(rate), tiles)
    while (surfaceState() === 'flying') advance()
    fly(1.1)
    expect(surfaceState()).toBe(state)
    const before = nose()
    send({ type: 'set-attitude-target', id: 'craft', target: { kind: 'seek-forward', vector: fromBodyFixed(DOWNHILL, spin, time) } })
    send({ type: 'set-attitude', id: 'craft', pitch: 1, yaw: 0, roll: 0 })
    fly(20)
    expect(tilt(nose(), before)).toBeLessThan(0.01)
    expect(lastControls().commandedTorque).toEqual([0, 0, 0])
    expect(lastControls().angularVelocity).toEqual([0, 0, 0])
    throttle(1)
    fly(2)
    if (state === 'landed') expect(tilt(nose(), before)).toBeGreaterThan(5)
    else expect(tilt(nose(), before)).toBeLessThan(0.01)
  })

  it('follows a level path out of the ground at orbital speed in few looks', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const sweep = vi.spyOn((await import('../terrain/contact')).HeldGround.prototype, 'sweep')
    start(at(PLACE, -1000), [0, 0, 0], [])
    start(at(PLACE, -2000 + clearance() - 0.5), DOWNHILL.map((value) => value * 1700) as Vec3, [])
    advance(1e-3)
    send({ type: 'ground', id: 'craft', tiles: tilesOf(flat(-2000)) })
    advance(10)
    expect(sweep.mock.calls.length).toBeGreaterThan(10)
    expect(sweep.mock.calls.length).toBeLessThan(6000)
    sweep.mockRestore()
    errors.mockRestore()
  })

  it('finds a dip into the ground between two high ends of a braking step', () => {
    const tiles = tilesOf(flat(-2000)).map((tile) => ({ ...tile, maxHeight: -1999 }))
    start(above(60), falling(50), tiles)
    throttle(1)
    fly(6, 6)
    expect(surfaceState()).toBe('crashed')
  })

  it('stops at the finest ground it holds, and says so once a flight', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const coarse = tilesOf(flat(-2000)).filter(({ id }) => id.lod <= 12)
    for (let flights = 1; flights <= 2; flights++) {
      start(above(10), falling(3), coarse)
      fly(8)
      expect(surfaceState()).toBe('landed')
      expect(errors).toHaveBeenCalledTimes(flights)
    }
    errors.mockRestore()
  })

  it('takes ground at any time, and forgets what is far from the craft', async () => {
    const keep = vi.spyOn((await import('../terrain/contact')).HeldGround.prototype, 'keepWithin')
    start(above(50), falling(0), [])
    const tiles = tilesOf(flat(-2000))
    send({ type: 'ground', id: 'craft', tiles })
    send({ type: 'ground', id: 'craft', tiles: tiles.map((tile) => ({ ...tile, id: { ...tile.id, bodyId: 'mars' } })) })
    fly(20)
    expect(surfaceState()).toBe('crashed')
    expectStanding(tiles)
    expect(keep).toHaveBeenCalledTimes(1)
    expect(keep.mock.calls[0][1]).toBeCloseTo(25_000)
    keep.mockRestore()
  })

  it('keeps the sphere for a body without relief', () => {
    start(at(PLACE, 10), falling(1), tilesOf(flat(-2000)), 0)
    fly(10)
    expect(surfaceState()).toBe('landed')
    expect(altitude(centre())).toBeCloseTo(clearance(), 3)
  })

  describe('two craft in one worker', () => {
    const rocket = craftOf(ascent)
    const moonCraft = craftOf(moonLanding)
    const tiles = tilesOf(slope(10))
    /** A rocket on Earth's pad, flown in small slices through its air, and a lander coming down on the Moon. */
    const CRAFT: VehicleInit[] = [{
      id: 'rocket', parentId: 'earth', position: { sector: [0, 0, 0], local: [-6_371_000, 0, 0] }, velocity: [0, 0, 465],
      aero: rocket.aero as VehicleAero,
      resources: { ...rocket.resources, mass: rocket.resources.dryMass + rocket.resources.fuelMass },
      parts: rocket.parts,
      partDefs: partDefsFor(rocket.parts),
    }, {
      id: 'lander', parentId: 'moon',
      position: { sector: [0, 0, 0], local: plus(moonStart, fromBodyFixed(above(20), spin, 0)) },
      velocity: plus(moonVelocity, fromBodyFixed(overGround(falling(3), above(20)), spin, 0)),
      resources: { ...moonCraft.resources, mass: 33_000 },
      parts: moonCraft.parts,
      partDefs: partDefsFor(moonCraft.parts),
      groundTiles: tiles,
    }]

    type Command = Extract<VehicleWorkerInbound, { id: string }>
    /** Before the advance of that number. */
    const COMMANDS: [step: number, command: Command][] = [
      [5, { type: 'set-throttle', id: 'rocket', value: 1 }],
      [20, { type: 'set-attitude-target', id: 'rocket', target: { kind: 'seek-forward', vector: [-0.95, 0.1, 0.3] } }],
      [30, { type: 'set-attitude', id: 'lander', pitch: 1, yaw: 0, roll: -1 }],
      [40, { type: 'set-attitude', id: 'lander', pitch: 0, yaw: 0, roll: 0 }],
      [50, { type: 'set-attitude-target', id: 'lander', target: { kind: 'damp' } }],
      [90, { type: 'stage', id: 'rocket' }],
      [110, { type: 'set-throttle', id: 'lander', value: 0.5 }],
    ]
    const BURNS = { rocket: { direction: [-1, 0, 0] as Vec3, remaining: 900 }, lander: { direction: up, remaining: 3 } }

    /** What the worker says of each craft over 15 s. */
    function flown(craft: VehicleInit[], commands = COMMANDS): Record<string, unknown[]> {
      posted = []
      const curvesTo = (to: number) => [earthCurve, moonCurve(Math.max(0, to - 0.1), to)]
      send(structuredClone<VehicleWorkerInbound>({
        type: 'init',
        bodyCurves: curvesTo(0),
        bodyGMs: [['earth', 3.986e14], ['moon', MOON_GM]],
        bodySurfaces: [
          ['earth', 6_371_000, 7.292e-5, 23.44, { loadRadiusMultiplier: 1, model: 'exponential', surfaceDensity: 1.225, scaleHeight: 8500, maxAltitude: 140_000 }],
          ['moon', RADIUS, angularVelocity, axialTilt],
        ],
        bodyGround: [['moon', spin.rotationPhase, axialTilt, LOWEST, HIGHEST]],
        vehicles: craft,
      }))
      for (let step = 1; step <= 150; step++) {
        for (const [when, command] of commands) if (when === step) send(command)
        send({ type: 'advance', targetTime: step / 10, bodyCurves: curvesTo(step / 10), burns: BURNS })
      }
      return Object.fromEntries(craft.map(({ id }) => [id, posted.flatMap((message): unknown[] =>
        message.type === 'vehicle-trajectories'
          ? [message.curves.find((curve) => curve.id === id), message.burnDeltaV[id]]
          : 'id' in message && message.id === id ? [message] : [])]))
    }

    it('each fly exactly as they do alone', () => {
      const [rocket, lander] = CRAFT
      const together = flown(CRAFT)
      expect(posted.filter(({ type }) => type === 'vehicle-trajectories')).toHaveLength(151)
      expect(lastControls()).toMatchObject({ id: 'lander', parentId: 'moon' })
      expect(together.rocket.at(-1)).toMatchObject({ parentId: 'earth', surfaceState: 'flying', currentStage: 1 })
      expect(together).toEqual({ ...flown([rocket]), ...flown([lander]) })
    })

    it.each([['rocket', 'lander'], ['lander', 'rocket']])('commands to the %s leave the %s alone', (commanded, other) => {
      const both = flown(CRAFT)
      const without = flown(CRAFT, COMMANDS.filter(([, { id }]) => id !== commanded))
      expect(without[other]).toEqual(both[other])
      expect(without[commanded]).not.toEqual(both[commanded])
    })
  })
})
