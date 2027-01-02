/**
 * What the craft's surfaces reflect, and the soft light that reaches them from all around: the sky with its sunset and
 * haze, the sunlit ground, or black space. Worked out for each pixel from the picture of the sky that the air is drawn
 * with (see atmosphere.ts), so it needs no pictures of its own. The sun is a light, which brings its own glint.
 */
import { Color, DataTexture, LinearFilter, Mesh, MeshStandardMaterial, Vector3 } from 'three'
import type { Object3D, Texture } from 'three'
import { Node } from 'three/webgpu'
import type { NodeBuilder, TextureNode } from 'three/webgpu'
import { PI, float, luminance, mix, texture, uniform, vec2, vec3 } from 'three/tsl'
import type { BodyMeta } from '../state/trajectories'
import { heatGlow } from './heat'
import { DAYLIGHT } from './lighting'
import type { Vec3 } from './lighting'

/** Columns and rows of the sky's picture. The upper half of the rows is sky, the lower half haze before the ground. */
export const [SKY_W, SKY_H] = [192, 128]
/** Rows of the picture of how clear the air is, laid out the same. */
export const CLEARNESS_H = 256
/** 1 matches the ground, whose albedo is drawn as if lit by a sun of pi; slightly over reads better. */
export const EXPOSURE = 1.2

/** Light from stars and lamps, so that a craft in the dark can still be made out. */
const NIGHT = 0.02
/** Land, as seen from low over it, where the body's own color is that of its sea. */
const LAND: Record<string, string> = { earth: '#85866f' }

/** One for each picture of the sky, as the renderer would take two that start out the same for one from then on. */
function noSky(light = 0): DataTexture {
  const black = new DataTexture(new Uint8Array([light, light, light, 255]), 1, 1)
  // As the real pictures have it: the shader that is built with this one is kept for them.
  black.minFilter = black.magFilter = LinearFilter
  black.needsUpdate = true
  return black
}
const [noSharp, noDull, allClear] = [noSky(), noSky(), noSky(255)]

const up = uniform(new Vector3(0, 1, 0))
const sun = uniform(new Vector3(1, 0, 0))
/** Light from the ground straight below. */
const ground = uniform(new Color(0))
/** Angles from straight up to the horizon and, seen from space, to the top of the air; below 0 from within it. */
const horizon = uniform(Math.PI / 2)
const airTop = uniform(-1)
const sky = texture(noSharp)
const dullSky = texture(noDull)
const clearness = texture(allClear)
/** For the tests. */
export const state = { ground, horizon, airTop }

/** The pictures that `buildAtmosphere` draws: of the sky, sharp and blurred, and of how much light from space comes through it; null for none. */
export function setSky(sharp: Texture | null, blurred = sharp, clear: Texture | null = null): void {
  clearness.value = clear ?? allClear
  sky.value = sharp ?? noSharp
  dullSky.value = blurred ?? noDull
}

/** Tells where the craft is, `fromBody` metres from the body's middle, and which way the sun is from there. `sunlight`: what an eclipse leaves of it, 0 to 1. */
export function lookAround(body: BodyMeta, fromBody: Vec3, towardSun: Vector3, sunlight = 1): void {
  up.value.set(...fromBody)
  const distance = Math.max(up.value.length(), body.radius)
  up.value.normalize()
  sun.value.copy(towardSun)
  const limb = (radius: number) => Math.PI - Math.asin(Math.min(1, radius / distance))
  horizon.value = limb(body.radius)
  const top = body.radius + (body.atmosphereRender?.shellHeight ?? 0)
  airTop.value = distance > top ? limb(top) : -1
  ground.value.set(LAND[body.id] ?? body.color).multiplyScalar(DAYLIGHT * sunlight * Math.max(0, up.value.dot(towardSun)))
}

// The layout of the pictures is that of `aThetaToV` and `aComposite`.
function rowOf(angle: Node<'float'>, rows = SKY_H): Node<'float'> {
  const half = rows / 2
  const over = horizon.sub(angle).div(horizon.sub(airTop.max(0))).clamp(0, 1).sqrt().oneMinus().mul(half - 1)
  const under = angle.sub(horizon).div(PI.sub(horizon)).clamp(0, 1).sqrt().mul(half - 1).add(half)
  return angle.greaterThan(horizon).select(under, over).add(0.5).div(rows) as unknown as Node<'float'>
}
function columnOf(way: Node<'vec3'>, height: Node<'float'>): Node<'float'> {
  const flatWay = way.sub(up.mul(height))
  const flatSun = sun.sub(up.mul(sun.dot(up)))
  const aside = flatWay.dot(flatSun).div(flatWay.length().mul(flatSun.length()).max(1e-6)).clamp(-1, 1)
  return aside.oneMinus().mul(0.5).sqrt().mul(SKY_W - 1).add(0.5).div(SKY_W) as unknown as Node<'float'>
}

/** What is left of a star's light in a direction. The eye can't pick it out against a bright sky, and the ground hides it. */
export function starlight(way: Node<'vec3'>): Node<'vec3'> {
  const height = way.dot(up).clamp(-1, 1).toVar() as unknown as Node<'float'>
  const angle = height.acos().toVar() as unknown as Node<'float'>
  const inAir = angle.greaterThan(airTop).select(1, 0)
  const bright = luminance(vec3((sky.sample(vec2(columnOf(way, height), rowOf(angle))) as TextureNode).level(float(0)))).mul(EXPOSURE).mul(inAir)
  const clear = mix(vec3(1), vec3((clearness.sample(vec2(0.5, rowOf(angle, CLEARNESS_H))) as TextureNode).level(float(0))), inAir)
  return clear.mul(bright.mul(-60).exp()).mul(angle.greaterThan(horizon).select(0, 1)) as unknown as Node<'vec3'>
}

class SurroundingsNode extends Node<'vec3'> {
  constructor() {
    super('vec3')
  }

  setup(builder: NodeBuilder) {
    // As three's own environments are asked: which way to look, and how dull the surface is.
    const { getUV, getTextureLevel } = (builder as NodeBuilder & { context: unknown }).context as { getUV: () => ReturnType<typeof vec3>; getTextureLevel: () => typeof horizon }
    const way = getUV().toVar()
    const dull = getTextureLevel().toVar()

    const height = way.dot(up).clamp(-1, 1)
    const angle = height.acos().toVar()
    // A dull surface takes in a wide cone, so it sees the horizon as a soft change.
    const blur = mix(0.01, 1.5, dull)
    const down = angle.smoothstep(horizon.sub(blur), horizon.add(blur)).toVar()
    // And what is small in the sky only fills part of that cone.
    const groundShare = mix(1, horizon.cos().add(1), dull)
    const airShare = mix(1, horizon.sub(airTop.max(0)).div(horizon), dull)

    const at = vec2(columnOf(way, height), rowOf(angle))
    const inAir = angle.smoothstep(airTop.sub(blur), airTop)
    const seen = (picture: typeof sky) => vec3((picture.sample(at) as TextureNode).level(float(0)))
    const air = mix(seen(sky), seen(dullSky), dull).mul(EXPOSURE).mul(inAir).mul(mix(airShare, groundShare, down))

    return air.add(vec3(ground).mul(down).mul(groundShare)).add(NIGHT)
  }
}

/** For `scene.environmentNode`, which only physical materials use. */
export const surroundings = new SurroundingsNode()

const reflecting = new WeakMap<MeshStandardMaterial, MeshStandardMaterial>()

/**
 * How much sun clouds around a craft get, 0 to 1, by its height above the horizon.
 * shortcut: none past the horizon, though far above a planet the sun still shines there; use the sun's own light if that is seen
 */
export const sunlight = () => Math.sqrt(Math.max(0, up.value.dot(sun.value)))

/**
 * Gives a mesh its own hold on the surroundings. From the scene alone they only reach it in frames in which it turns:
 * a craft that drifts would keep old reflections, or use a sky that is gone. The workshop shows the same materials
 * without them, so the flight takes copies. Those also glow when hot.
 */
export function reflectSurroundings(mesh: Object3D): void {
  if (!(mesh instanceof Mesh && mesh.material instanceof MeshStandardMaterial) || 'envNode' in mesh.material) return
  const original: MeshStandardMaterial = mesh.material
  let copy = reflecting.get(original)
  if (!copy) reflecting.set(original, (copy = Object.assign(original.clone(), { envNode: surroundings, emissiveNode: heatGlow })))
  mesh.material = copy
}
