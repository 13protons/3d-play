import { BufferAttribute, CylinderGeometry, DoubleSide, Vector3 } from 'three'
import type { Object3D } from 'three'
import { MeshBasicNodeMaterial } from 'three/webgpu'
import { cameraPosition, cos, mix, modelWorldMatrix, mx_noise_float, sin, time, uniform, uv, varying, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { EngineModule } from '../sim/vehicle/parts'
import { glowing, OVER_HAZE } from './overHaze'
import { ownNumber } from './ownNumber'
import { exhaustOf } from './exhaust'

/** In radii of the bell's mouth, at full throttle in thick air. */
const LENGTH = 30

/** The first ring of triangles closes the mouth, so that one does not look into a dark bell from behind. */
const RINGS = 33
// Only its `uv` counts: around it, and along it from the mouth.
export const TUBE = new CylinderGeometry(1, 1, 1, 24, RINGS, true)
TUBE.setAttribute('uv', new BufferAttribute(TUBE.attributes.uv.array.map((v, i) => (i % 2 ? 1 - v : v)), 2))

/** Gas that fills a wider tube glows less. */
const mouthShare = (r: Node<'float'>, mouth: Node<'float'>) => mouth.div(r).min(1).pow(1.3)

/**
 * The exhaust of one engine, along -Z from the mouth of its bell. It is a tube whose shader shapes and lights it: bright
 * where one looks through much gas, and nothing at its outline, so that it looks like a body of glowing gas.
 */
function buildFlame() {
  // What `burn` sets, and the radius of the bell's mouth.
  const [spread, far, gap, diamonds, length, air, power, mouth] = ['spread', 'far', 'gap', 'diamonds', 'length', 'air', 'power', 'mouth'].map(ownNumber)
  const u = { spread, far, gap, diamonds, length, air, power }
  const radius = (z: Node<'float'>) => {
    const grown = u.far.sub(1)
    // Towards its final width, starting at the angle it has at the edge; more as it mixes with the air.
    const settled = z.mul(u.spread.abs()).div(grown.abs().max(0.01)).negate().exp().oneMinus().mul(grown).add(1)
    const bulge = z.div(u.gap).mul(2 * Math.PI).cos().oneMinus().mul(0.05).mul(u.diamonds)
    return settled.add(bulge).add(z.mul(0.035).mul(u.air)).mul(mouth)
  }
  const around = uv().x.mul(2 * Math.PI)
  const t = uv().y.mul(RINGS).sub(1).div(RINGS - 1).max(0)
  const z = t.pow(1.6).mul(u.length) as unknown as Node<'float'>
  const r = radius(z).mul(uv().y.mul(RINGS).min(1))
  const slope = radius(z.add(0.1) as unknown as Node<'float'>).sub(radius(z)).div(mouth.mul(0.1))
  const place = vec3(cos(around).mul(r), sin(around).mul(r), z.mul(mouth).negate())
  const toCamera = cameraPosition.sub(modelWorldMatrix.mul(vec4(place, 1)).xyz)
  const outward = modelWorldMatrix.mul(vec4(cos(around), sin(around), slope, 0)).xyz

  const facing = varying(outward).normalize().dot(varying(toCamera).normalize()).abs()
  // Where the line of sight comes nearest to the axis, so that the near and the far wall show the same diamonds.
  const sight = varying(toCamera).normalize()
  const axis = varying(modelWorldMatrix.mul(vec4(0, 0, -1, 0)).xyz)
  const across = sight.sub(axis.mul(sight.dot(axis)))
  const fromAxis = varying(modelWorldMatrix.mul(vec4(cos(around).mul(r), sin(around).mul(r), 0, 0)).xyz)
  const toNearest = fromAxis.dot(across).div(across.dot(across).max(0.02)).negate()
  /** From the axis, 0 to 1, and along it in radii of the mouth. */
  const aside = fromAxis.add(across.mul(toNearest)).length().div(varying(r).max(0.01)).min(1)
  const down = varying(z).add(toNearest.mul(sight.dot(axis)).div(mouth)).max(0)
  const share = varying(z).div(u.length)
  const thin = mouthShare(varying(r).max(0.01) as unknown as Node<'float'>, mouth)
  // At the corners, which are closer together than the waves of the noise: up close each pixel cost too much.
  const flicker = varying(mx_noise_float(vec3(cos(around), sin(around), z.mul(0.25).sub(time.mul(14))))).mul(share.mul(0.9).add(0.15)).add(1)

  const body = facing.pow(1.5).mul(share.oneMinus().max(0).pow(1.5)).mul(flicker).mul(mix(1.6, 2.6, u.air.smoothstep(0, 0.25)))
  const core = aside.div(share.oneMinus().max(0.01)).smoothstep(0, 0.75).oneMinus().mul(down.div(9).negate().exp()).mul(3)
  // Each diamond is a soft brighter knot on the axis, half a gap after the last squeeze. Mixing with the air soon blurs them away.
  const fromDiamond = down.div(u.gap).fract().sub(0.5).abs()
  const diamond = aside.div(0.8).pow(2).add(fromDiamond.div(0.42).pow(2)).smoothstep(0, 1).oneMinus().mul(down.div(u.gap).mul(-0.8).exp()).mul(u.diamonds).mul(share.oneMinus()).mul(3.5)

  // In air it burns on with soot, which glows orange; above it only the hot gas is left, pale and soon gone.
  const edge = mix(vec3(0.5, 0.6, 1), vec3(1, 0.36, 0.08), u.air.smoothstep(0, 0.25))
  const hot = vec3(1, 0.72, 0.4)
  const light = uv().y.mul(RINGS).lessThan(1).select(hot.mul(3), edge.mul(body).add(hot.mul(core.add(diamond)).mul(facing.smoothstep(0, 0.5))))

  const material = new MeshBasicNodeMaterial({ ...OVER_HAZE, side: DoubleSide, forceSinglePass: true })
  material.positionNode = place
  material.colorNode = glowing(light.mul(thin).mul(u.power).mul(0.5) as unknown as Node<'vec3'>)
  return material
}

/** For `TUBE`. All flames share it. */
export const FLAME = buildFlame()

/** Sets the flame that a mesh shows for this moment. `mouth`: radius of its bell's. `alone`: no other engine burns beside it, whose shocks would cross its own. */
export function burn({ userData }: Object3D, mouth: number, engine: EngineModule, throttle: number, air: number, alone: boolean): void {
  const { spread, farRadius, diamondGap, diamonds } = exhaustOf(engine, throttle, air)
  Object.assign(userData, {
    mouth,
    spread,
    far: farRadius,
    gap: diamondGap,
    diamonds: alone ? diamonds : 0,
    length: LENGTH * throttle ** 0.7 * Math.max(1, farRadius) ** 0.6,
    air: Math.min(1, air),
    power: 0.4 + 0.6 * throttle,
  })
}

/**
 * The light of the player's exhaust, in the scene's axes, for what it shines on. `at` is the mouth of the bell, as
 * the flame's `middle` is under the deck at liftoff.
 */
export const flameLight = { at: uniform(new Vector3()), middle: new Vector3(), candela: uniform(0) }
export const FLAME_COLOR = [1, 0.5, 0.2] as const
/** Candela for each square metre of the bell's mouth. */
const SHINE = 8000
/** Metres from the mouth to the middle. */
export const FLAME_MIDDLE = 12

/** Its light on the ground and the pad. shortcut: nothing shades it, not even the deck above the flame trench */
export function flameShine(position: Node<'vec3'>, normal: Node<'vec3'>): Node<'vec3'> {
  const way = flameLight.at.sub(position).toVar()
  // It is a long flame and no point, so it is not blinding from close by.
  const distance = way.dot(way).add(200)
  return vec3(...FLAME_COLOR).mul(normal.dot(way.div(distance.sqrt())).max(0).mul(flameLight.candela).div(distance.mul(Math.PI))) as unknown as Node<'vec3'>
}

export const flameCandela = (mouth: number, throttle: number) => SHINE * Math.PI * mouth * mouth * throttle
