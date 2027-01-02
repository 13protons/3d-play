import { BufferAttribute, BufferGeometry, DataTexture, DynamicDrawUsage, FloatType, InstancedBufferAttribute, InstancedBufferGeometry, NearestFilter, RGBAFormat, Vector3 } from 'three'
import type { Object3D } from 'three'
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu'
import { attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, hash, instanceIndex, int, ivec2, mix, modelWorldMatrix, positionGeometry, texture, textureLoad, uniform, varying, vec2, vec3, vec4 } from 'three/tsl'
import { fromBodyFixed, toBodyFixed } from '../sim/terrain/bodyFrame'
import type { BodySpin } from '../sim/terrain/bodyFrame'
import { FLAME_COLOR, flameLight } from './flame'
import { SMOKY } from './overHaze'
import { bodySurfaceOrientationEuler } from './rotation'
import { drawBillows } from './smokePicture'
import { towardSun } from './sunShadows'

type Triple = [number, number, number]
type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

const [up, aside] = [new Vector3(), new Vector3()]

/** Points along the column. They lie farther apart higher up, so that it reaches from the ground to where the air ends. */
export const POINTS = 1536
const gapAt = (over: number) => Math.min(40, Math.max(2, 0.008 * over))
/**
 * Puffs of smoke that rolls over the ground, which have their own room so that a long column does not use it up. One in
 * `KEEP` lasts, and grows into the place of the others, which are soon gone.
 * shortcut: a minute and a half of it, then the oldest go; keep fewer if craft are to hover for longer
 */
const KEEP = 5
const [LASTING, BRIEF] = [720, 500]
/** Seconds of age between which the brief ones go. */
const THINS = [8, 15] as const
/** Seconds of the simulation. Each billow goes at its own time before that. */
const LIFE = 300
/** Puffs a second, if all the smoke rolls. */
const ROLLING = 40
/** Metres over which smoke appears at the end of the flame. */
const FADES_IN = 10
/** Seconds without frames, as in the map, over which the path can still be told from its ends. */
const LONGEST_GAP = 60
/** Thrust, in newtons, for which the sizes here are right. */
const USUAL_THRUST = 1.2e6

/**
 * Speed of a jet times the distance from its engine, which stays the same as it drags more and more air along
 * (a round turbulent jet; 7.4 is on its axis, and half of that about its mean).
 */
const jetOf = (thrust: number, air: number) => 3.7 * Math.sqrt(thrust / (1.2 * Math.max(air, 1e-3)))

/**
 * How much of the smoke, 0 to 1, rolls away over the ground. The jet carries it along until it is no faster than the
 * craft leaves it behind. Where the ground is nearer than that, it turns aside there.
 */
export const shareRolling = (jet: number, distance: number, speed: number) => distance < Infinity ? Math.max(0, 1 - (Math.max(0, distance) * speed) / jet) : 0

/** Seconds back in time at which the craft's speed is taken. */
const MOMENT = 0.002

interface Moving { at: Triple; speed: Triple }

/** Where something is, `share` of the way between two moments `seconds` apart: the smooth path that fits both. */
export function between(from: Moving, to: Moving, seconds: number, share: number): Triple {
  const [s, left] = [share, 1 - share]
  return from.at.map((v, i) => left * left * (1 + 2 * s) * v + s * s * (3 - 2 * s) * to.at[i] + seconds * s * left * (left * from.speed[i] - s * to.speed[i])) as Triple
}

/** 0 to 1, without order but the same each time. */
const scatter = (i: number) => Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1

/** Metres from the middle of the column to its edge: wide within seconds, then ever slower. */
const columnRadius = (age: Float) => age.div(-1.2).exp().oneMinus().mul(5).add(2).add(age.sqrt().mul(1.5)) as unknown as Float
const world = (place: Node) => modelWorldMatrix.mul(vec4(place as Vec3, 1)).xyz as unknown as Vec3
const turned = (way: Node) => modelWorldMatrix.mul(vec4(way as Vec3, 0)).xyz as unknown as Vec3

/**
 * The smoke that engines leave. It stays where it was left and turns with the planet, so only places and moments are
 * kept; the shaders spread it, thin it and light it by its age.
 * - `column`: one band along the path, turned to the camera and lit as if it were round. It has no gaps at any speed.
 * - `ends`: puffs in its place where one looks along it, and the band would be seen edge on.
 * - `cloud`: puffs that roll away over the ground, where the jet still has speed left when it gets there.
 */
export function buildSmoke() {
  const billows = drawBillows()
  const now = uniform(0)
  const light = uniform(1)
  const sun = uniform(towardSun)
  const oldest = uniform(0)
  const count = uniform(0)
  /** Metres along the column to its end at the engine. */
  const end = uniform(0)
  const metresLeft = (metres: Node) => end.sub(metres as Float)

  /** Light on smoke from the direction that its surface faces, with the sun in the same axes: aside, along, and to the eye. */
  const shade = (facing: Node, sunHere: Node, bulge: Node, fire: Node) => {
    const lit = (facing as Vec3).normalize().dot(sunHere as Vec3).mul(0.5).add(0.5)
    const white = mix(vec3(0.2, 0.23, 0.28), vec3(1, 0.98, 0.94), lit)
    return white.mul(light).add(fire as Vec3).mul((bulge as Float).mul(0.5).add(0.6)) as unknown as Vec3
  }
  const fireAt = (place: Vec3) => {
    const way = flameLight.at.sub(place)
    return vec3(...FLAME_COLOR).mul(flameLight.candela.div(way.dot(way).add(200).mul(Math.PI)).mul(0.12).min(0.7))
  }
  /** Thin billows go first, so that old smoke breaks up. */
  const lasts = (bulge: Node, age: Node) => {
    const gone = (age as Float).div(LIFE).mul(1.4).sub(0.3)
    return (bulge as Float).smoothstep(gone.sub(0.1), gone.add(0.3)).mul((age as Float).lessThan(LIFE).select(1, 0))
  }
  const through = (thick: Node) => (thick as Float).max(0).negate().exp().oneMinus()
  const material = (clip: Node, color: Vec3, density: Node) => {
    const made = new MeshBasicNodeMaterial({ ...SMOKY })
    made.vertexNode = clip as Node<'vec4'>
    made.colorNode = vec4(color.mul(density as Float), density as Float) as unknown as Node<'vec4'>
    return made
  }
  /** A round puff, each cut from another place of the billows. `bulges`: whether it hides things as far off as its near side, so that the ground does not slice it. */
  const puff = (place: Vec3, radius: Float, age: Node, thick: Node, seed: Node, bulges = false) => {
    const corner = positionGeometry.xy as unknown as Vec2
    const seen = cameraViewMatrix.mul(vec4(place, 1))
    const from = vec2(hash(seed as Float), hash((seed as Float).add(1000)))
    const look = texture(billows, varying(corner.mul(0.3).add(from)))
    const p = varying(corner)
    const round = p.dot(p).oneMinus()
    const body = round.add(look.x.sub(0.5).mul(1.1)).smoothstep(0.05, 0.9).mul(round.smoothstep(0, 0.25))
    const facing = vec3(p.add(look.yz.sub(0.5).mul(1.3)), round.max(0).sqrt())
    const nearby = seen.z.negate().smoothstep(2, 15)
    return material(
      // Nearer along the same lines of sight, it looks the same.
      cameraProjectionMatrix.mul(vec4(seen.xyz.add(vec3(corner.mul(radius).mul((thick as Float).greaterThan(0).select(1, 0)), 0)).mul(bulges ? radius.div(seen.xyz.length()).oneMinus().max(0.1) : 1), 1)),
      shade(facing, varying(cameraViewMatrix.mul(vec4(sun, 0)).xyz), look.x, varying(fireAt(place))),
      through(body.mul(varying((thick as Float).mul(nearby))).mul(lasts(look.x, varying(age as Float)))),
    )
  }

  // Two texels a point: where, in metres from the first along the planet's own axes, and when; then metres along the
  // column, how much smoke, and how much wider it spreads in thin air.
  const points = new DataTexture(new Float32Array(POINTS * 8), 2, POINTS, RGBAFormat, FloatType)
  points.minFilter = points.magFilter = NearestFilter
  const slotOf = (k: Float) => int(oldest.add(k).add(0.5).mod(POINTS))
  const point = (k: Float, texel: number) => textureLoad(points, ivec2(int(texel), slotOf(k))) as unknown as Node<'vec4'>
  const along = (k: Float) => {
    const [here, about] = [point(k, 0).toVar(), point(k, 1).toVar()]
    const age = now.sub(here.w).max(0)
    const radius = columnRadius(age as unknown as Float).mul(about.z).toVar() as unknown as Float
    const place = world(here.xyz).toVar() as unknown as Vec3
    const way = turned(point(k.add(1).min(count.sub(1)) as unknown as Float, 0).xyz.sub(point(k.sub(1).max(0) as unknown as Float, 0).xyz)).add(vec3(0, 1e-4, 0)).normalize().toVar() as unknown as Vec3
    const toEye = cameraPosition.sub(place).normalize().toVar() as unknown as Vec3
    // As much smoke as before, in a wider column.
    const thick = about.y.mul(35).div(radius)
    return { age, radius, place, way, toEye, thick, metres: about.x, endOn: way.dot(toEye).abs() }
  }

  const band = new BufferGeometry()
  band.setAttribute('position', new BufferAttribute(Float32Array.from({ length: POINTS * 6 }, (_, i) => [Math.floor(i / 6), i % 6 < 3 ? -1 : 1, 0][i % 3]), 3))
  band.setIndex(Array.from({ length: POINTS - 1 }, (_, i) => [0, 1, 2, 2, 1, 3].map((corner) => 2 * i + corner)).flat())
  band.setDrawRange(0, 0)
  const columnMaterial = (() => {
    const { age, radius, place, way, toEye, thick, metres, endOn } = along(positionGeometry.x as unknown as Float)
    const side = way.cross(toEye).add(vec3(1e-5, 0, 0)).normalize().toVar()
    const edge = place.add(side.mul(radius).mul(positionGeometry.y))
    const x = varying(positionGeometry.y)
    const on = varying(vec2(radius.mul(positionGeometry.y), metres))
    // Seen at a slant the billows would be squashed into rings, so they are as much longer there, in doublings that
    // blend: each of the two lengths changes only where nothing of it shows.
    const across = endOn.mul(endOn).oneMinus().max(0.005).sqrt().toVar()
    const doublings = varying(across.log2().negate())
    const even = doublings.mul(0.5).add(0.5).floor().mul(2)
    const odd = doublings.mul(0.5).floor().mul(2).add(1)
    const billowsAt = (longer: Node) => {
      const at = on.div(vec2(1, (longer as Float).exp2()))
      return texture(billows, at.div(50)).xyz.mul(0.7).add(texture(billows, at.div(23)).xyz.mul(0.3))
    }
    const look = mix(billowsAt(even), billowsAt(odd), doublings.sub(even).abs()).toVar()
    // Its end is round too, which shows at a slant.
    const cap = varying(radius.mul(endOn).div(across))
    const begins = metresLeft(on.y).sub(cap.mul(x.mul(x).oneMinus().max(0).sqrt().oneMinus())).smoothstep(0, cap.add(FADES_IN))
    // Its outline follows the billows.
    const out = x.abs().div(look.x.mul(0.75).add(0.4).min(1))
    const depth = out.mul(out).oneMinus().max(0)
    const facing = vec3(x.add(look.y.sub(0.5).mul(1.3)), look.z.sub(0.5).mul(1.3), x.mul(x).oneMinus().max(0).sqrt())
    const sunHere = varying(vec3(sun.dot(side), sun.dot(way), sun.dot(side.cross(way))))
    const nearby = cameraPosition.distance(place).smoothstep(2, 15)
    return material(
      cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(edge, 1))),
      shade(facing, sunHere, look.x, varying(fireAt(place))),
      through(varying(thick.mul(nearby).mul(endOn.smoothstep(0.985, 0.998).oneMinus()).div(across.max(0.3))).mul(depth).mul(look.x.add(0.3)).mul(lasts(look.x, varying(age))).mul(begins)),
    )
  })()

  const square = () => {
    const geometry = new InstancedBufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3)).setIndex([0, 1, 2, 0, 2, 3])
    geometry.instanceCount = 0
    return geometry
  }
  const endsGeometry = square()
  const endsMaterial = (() => {
    const k = instanceIndex.toFloat() as unknown as Float
    const { age, radius, place, thick, metres, endOn } = along(k)
    return puff(place, radius.mul(1.25) as unknown as Float, age, thick.mul(0.3).mul(endOn.smoothstep(0.97, 0.995)).mul(metresLeft(metres).smoothstep(0, FADES_IN)), slotOf(k))
  })()

  const cloudGeometry = square()
  // As a point's first texel; then speed along the same axes, and radius.
  const places = new InstancedBufferAttribute(new Float32Array((LASTING + BRIEF) * 4), 4).setUsage(DynamicDrawUsage)
  const rolls = new InstancedBufferAttribute(new Float32Array((LASTING + BRIEF) * 4), 4).setUsage(DynamicDrawUsage)
  cloudGeometry.setAttribute('puff', places).setAttribute('puffRoll', rolls)
  const cloudMaterial = (() => {
    const [from, roll] = [attribute<'vec4'>('puff', 'vec4'), attribute<'vec4'>('puffRoll', 'vec4')]
    const age = now.sub(from.w).max(0)
    // What slows in proportion to its distance has gone as the root of the time.
    const speed = roll.xyz.length().max(1e-3)
    const rolled = age.mul(speed).mul(2).add(25).sqrt().sub(5)
    const place = world(from.xyz.add(roll.xyz.div(speed).mul(rolled)))
    const later = age.smoothstep(...THINS)
    const lasting = instanceIndex.lessThan(LASTING).select(1, 0)
    // It takes in air as it goes, so it widens with its way and thins as much.
    const wide = roll.w.mul(age.mul(0.6).add(0.4).min(1)).add(rolled.mul(0.16))
    const thick = age.mul(4).min(1).mul(3).mul(roll.w).div(wide.max(0.01)).min(2.5).mul(later.mul(lasting.oneMinus()).oneMinus())
    return puff(place, wide.mul(later.mul(lasting).mul(0.9).add(1)) as unknown as Float, age, thick, instanceIndex.add(7), true)
  })()

  let first: Triple | null = null
  let start = 0
  /** Points laid down for good. The one after them moves with the engine while it smokes. */
  let laid = 0
  let puffs = 0
  let last: Triple = [0, 0, 0]
  let metres = 0
  let smoking = false
  /** Where the last smoke left and how fast that place moved, over the planet. */
  let before: Moving | null = null
  let lastSmoke = -Infinity
  let lastBody: BodySpin | null = null
  let lastTime = 0

  function setPoint(at: Triple, time: number, metres: number, smoke: number, spread: number): void {
    ;(points.image.data as Float32Array).set([at[0] - first![0], at[1] - first![1], at[2] - first![2], time - start, metres, smoke, spread, 0], (laid % POINTS) * 8)
    points.needsUpdate = true
  }

  /** Leaves a puff that rolls away over the ground from where the jet meets it. `way` is that of the jet. */
  function roll(at: Triple, tick: number, over: number, way: Vector3, distance: number, jet: number, share: number, size: number): void {
    up.set(...at).normalize()
    // A new way each time, never near one it just took, but more of them the way that a slanted jet blows.
    aside.set(up.z, up.x, up.y).cross(up).normalize().applyAxisAngle(up, tick * 2.4)
    aside.addScaledVector(way, 1).addScaledVector(up, -way.dot(up)).addScaledVector(up, 0.15 * scatter(tick + 0.5))
    // As wide as the jet there.
    const wide = 0.1 * distance + 2 * size
    const from = new Vector3(...at).addScaledVector(way, distance).addScaledVector(up, 3 * size + Math.min(0, over)).addScaledVector(aside, wide).sub(new Vector3(...first!))
    // Over the ground too, speed falls as the distance grows, and most of it goes into swirls.
    aside.multiplyScalar(0.12 * jet * (0.1 + 0.9 * scatter(tick)))
    const nth = puffs++
    // The lasting ones have the first slots.
    const slot = nth % KEEP ? LASTING + ((nth - Math.ceil(nth / KEEP)) % BRIEF) : (nth / KEEP) % LASTING
    places.setXYZW(slot, ...from.toArray(), tick / ROLLING - start)
    rolls.setXYZW(slot, ...aside.toArray(), (5 + 3 * scatter(tick + 0.25)) * size * Math.sqrt(share))
    for (const numbers of [places, rolls]) {
      numbers.addUpdateRange(slot * 4, 4)
      numbers.needsUpdate = true
    }
  }

  /** Ends the column where the engine stopped. */
  function finish(): void {
    if (!smoking) return
    const head = (laid % POINTS) * 8
    const data = points.image.data as Float32Array
    data[head + 5] = 0
    points.needsUpdate = true
    // So far on that the next smoke, which fades in at its end, leaves this alone.
    metres = data[head + 4] + 500
    laid++
    smoking = false
  }

  /**
   * Call it every frame. `above`: where the craft is from the planet's middle, at `time` and just before. `out`: where
   * the smoke leaves, from the craft, or null for none now. `jet`: which way it blows, and with how many newtons.
   * `ground`: metres of the ground below from the planet's middle. `air`: pressure as a share of that at sea level.
   */
  function update(body: BodySpin, time: number, above: (time: number) => Triple, out: Vector3 | null, { way, thrust }: { way: Vector3; thrust: number }, ground = -Infinity, air = 1): void {
    // The clock also steps back a little when the game is paused.
    // Long after the last smoke, all of it is gone, and the new could be so far away that 32 bits are too few.
    if (body !== lastBody || time < lastTime - 1 || (out && time > lastSmoke + LIFE)) {
      first = null
      laid = puffs = metres = 0
      ;(rolls.array as Float32Array).fill(0)
      rolls.clearUpdateRanges()
      rolls.addUpdateRange(0, rolls.array.length)
      rolls.needsUpdate = true
      smoking = false
      lastTime = time
      before = null
    }
    lastBody = body
    const leftAt = (moment: number) => {
      const [x, y, z] = above(moment)
      return toBodyFixed(out ? [x + out.x, y + out.y, z + out.z] : [x, y, z], body, moment)
    }
    if (out) {
      const at = leftAt(time)
      const speed = leftAt(time - MOMENT).map((v, i) => (at[i] - v) / MOMENT) as Triple
      if (time - lastTime > LONGEST_GAP) before = null
      if (!before) {
        finish()
        lastTime = Math.max(lastTime, time - 1 / 30)
      }
      const passed = time - lastTime
      const from = before ?? { at: at.map((v, i) => v - speed[i] * passed) as Triple, speed }
      before = { at, speed }
      lastSmoke = time
      // One long frame leaves as much as many short ones.
      const steps = Math.max(first ? 0 : 1, Math.min(600, Math.ceil(passed * 30)))
      const jet = jetOf(thrust, air)
      const size = Math.sqrt(thrust / USUAL_THRUST)
      const blows = new Vector3(...toBodyFixed(way.toArray(), body, time))
      let previous = from.at
      for (let step = 1; step <= steps; step++) {
        const earlier = lastTime + (passed * (step - 1)) / steps
        const moment = lastTime + (passed * step) / steps
        const at = between(from, before, passed, step / steps)
        if (!first) [first, start] = [at, moment]
        const over = Math.hypot(...at) - ground
        const speed = Math.hypot(at[0] - previous[0], at[1] - previous[1], at[2] - previous[2]) / Math.max(1e-3, moment - earlier)
        previous = at
        // Along the jet to the ground, if it blows that way at all.
        const fall = -blows.dot(up.set(...at).normalize())
        const distance = fall > 0.05 ? Math.max(0, over) / fall : Infinity
        const share = shareRolling(jet, distance, speed)
        if (share > 0) for (let tick = Math.floor(earlier * ROLLING) + 1; tick <= moment * ROLLING; tick++) roll(at, tick, over, blows, distance, jet, share, size)
        if (over < 0) continue
        // No smoke across the gap since the engine last ran.
        if (!smoking) {
          setPoint(at, moment, metres, 0, 1)
          laid++
          last = at
          smoking = true
        }
        const gone = Math.hypot(at[0] - last[0], at[1] - last[1], at[2] - last[2])
        // What does not roll stays here, and a fast craft spreads it over more of its way.
        const smoke = (1 - share) * Math.min(1, air / 0.25) * Math.min(1, 150 / speed) ** 0.5
        const spread = size * Math.max(0.03, Math.min(1, air)) ** -0.3
        const done = gone >= gapAt(Number.isFinite(over) ? over : 0)
        setPoint(at, moment, metres + gone, smoke, spread)
        end.value = metres + gone
        if (!done) continue
        laid++
        metres += gone
        last = at
        setPoint(at, moment, metres, smoke, spread)
      }
    } else {
      before = null
      finish()
    }
    lastTime = time
    const all = laid + (smoking ? 1 : 0)
    const shown = Math.min(POINTS, all)
    oldest.value = (all - shown) % POINTS
    count.value = shown
    // Never nothing, which browsers warn about.
    band.setDrawRange(0, Math.max(1, shown - 1) * 6)
    endsGeometry.instanceCount = shown
    // A slot not used yet has no size.
    cloudGeometry.instanceCount = puffs ? LASTING + BRIEF : 0
    now.value = time - start
  }

  /** Puts the smoke where it belongs around the craft, which is at `above` from the planet's middle, in this much light. */
  function place(object: Object3D, [x, y, z]: Triple, brightness = 1): void {
    light.value = brightness
    object.visible = !!first && lastTime < lastSmoke + LIFE
    if (!lastBody || !first) return
    const at = fromBodyFixed(first, lastBody, lastTime)
    object.position.set(at[0] - x, at[1] - y, at[2] - z)
    object.rotation.set(...bodySurfaceOrientationEuler({ ...lastBody, simTime: lastTime }))
  }

  function dispose(): void {
    for (const thing of [billows, points, band, endsGeometry, cloudGeometry, columnMaterial, endsMaterial, cloudMaterial]) thing.dispose()
  }

  return {
    column: { geometry: band, material: columnMaterial },
    ends: { geometry: endsGeometry, material: endsMaterial },
    cloud: { geometry: cloudGeometry, material: cloudMaterial },
    points, update, place, dispose,
  }
}
