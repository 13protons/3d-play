import { DataTexture, DataUtils, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, Vector3 } from 'three'
import type { Node } from 'three/webgpu'
import { attribute, cameraPosition, exp, float, Fn, If, mix, positionWorld, select, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import type { Vec3 } from '../sim/terrain/cube'
import type { Relief } from './terrain/drawnTiles'

/**
 * The same waves at a few sizes: metres until they repeat, how steep they are (root mean square), and
 * metres a second along the body's axes. The first two cross, so that their sum changes shape.
 */
export const WAVE_LAYERS: { size: number; steepness: number; drift: Vec3 }[] = [
  { size: 17, steepness: 0.11, drift: [0.7, 0.9, 0.8] },
  { size: 29, steepness: 0.1, drift: [-0.8, 0.5, -1.1] },
  { size: 190, steepness: 0.06, drift: [2.5, -1.5, 3] },
]
/** Mean square slope of ripples too small to draw. */
const FINEST_RIPPLES = 0.004
/** The sun's reflection levels off toward this. With the sky's it stays below the bloom's threshold, see RenderPipeline. */
const BRIGHTEST = 1
/** Repeats of a wave layer between it and the eye over which it blends into plain roughness. */
const FADING = [1500, 3000]
/** The most seconds that the waves go on in a frame, or they would boil in time warp. */
const LONGEST_STEP = 0.1

/** Where the waves are around the camera. Kept in 64 bits, as places on a planet are too large for the shader's 32. */
export class WaterMotion {
  /** For each layer, how far the camera is through a repeat along each axis, 0 to 1. */
  readonly offsets = WAVE_LAYERS.map(() => new Vector3())
  private seconds = 0
  private last?: number

  /** Call it every frame, with the body-fixed place of the camera and the simulation's time. */
  follow(eye: Vec3, time: number): void {
    this.seconds += Math.min(LONGEST_STEP, Math.max(0, time - (this.last ?? time)))
    this.last = time
    WAVE_LAYERS.forEach(({ size, drift }, layer) => {
      const [x, y, z] = eye.map((value, axis) => {
        const repeats = (value - drift[axis] * this.seconds) / size
        return repeats - Math.floor(repeats)
      })
      this.offsets[layer].set(x, y, z)
    })
  }
}

const SIDE = 256
const WAVES = 48

/**
 * Slopes of a patch of waves that repeats, of mean square 1: along x, along y, and their squares' sum.
 * Its mipmaps average those, so from afar the squares still tell how rough the flattened waves are.
 */
export function waveSlopes(): Float32Array {
  const slopes = new Float32Array(SIDE * SIDE * 4)
  const sine = Float32Array.from({ length: SIDE }, (_, i) => Math.sin(2 * Math.PI * i / SIDE))
  // Steps of the golden ratio spread the directions and starts without a pattern.
  const spread = (i: number, step: number) => (i * step) % 1
  for (let wave = 0; wave < WAVES; wave++) {
    const count = 2 * 14 ** (wave / (WAVES - 1))
    const angle = (spread(wave + 1, 0.618034) - 0.5) * 2.6 + 0.6
    // Whole waves only, or the patch would not repeat.
    const [across, along] = [Math.round(count * Math.cos(angle)), Math.round(count * Math.sin(angle))]
    const length = Math.hypot(across, along)
    if (!length) continue
    const start = Math.floor(spread(wave + 1, 0.754878) * SIDE)
    for (let y = 0; y < SIDE; y++) {
      for (let x = 0; x < SIDE; x++) {
        const slope = sine[(across * x + along * y + start) & (SIDE - 1)]
        const i = (y * SIDE + x) * 4
        slopes[i] += slope * across / length
        slopes[i + 1] += slope * along / length
      }
    }
  }
  let sum = 0
  for (let i = 0; i < slopes.length; i += 4) sum += slopes[i] ** 2 + slopes[i + 1] ** 2
  const scale = Math.sqrt(SIDE * SIDE / sum)
  for (let i = 0; i < slopes.length; i += 4) {
    slopes[i] *= scale
    slopes[i + 1] *= scale
    slopes[i + 2] = slopes[i] ** 2 + slopes[i + 1] ** 2
    slopes[i + 3] = 1
  }
  return slopes
}

let waves: DataTexture | undefined
function waveTexture(): DataTexture {
  if (waves) return waves
  waves = new DataTexture(Uint16Array.from(waveSlopes(), DataUtils.toHalfFloat), SIDE, SIDE, RGBAFormat, HalfFloatType)
  waves.wrapS = waves.wrapT = RepeatWrapping
  waves.magFilter = LinearFilter
  waves.minFilter = LinearMipmapLinearFilter
  waves.generateMipmaps = true
  waves.needsUpdate = true
  return waves
}

/** The bed seen through water: red goes first, so shallows are turquoise. */
export function underWater(deep: Node<'vec3'>, bed: Node<'vec3'>, depth: Node<'float'>): Node<'vec3'> {
  return deep.add(bed.mul(0.8).sub(deep).mul(vec3(exp(depth.mul(-0.6)), exp(depth.mul(-0.2)), exp(depth.mul(-0.17)))))
}

const fromEye = (turn: Relief['turn']) => vec4(positionWorld.sub(cameraPosition), 0).mul(uniform(turn)).xyz

/** The slope of the waves at each point, in the scene, and the mean square slope of those too small to see there. */
function wavesAt({ turn, water }: Relief, nearStep: { x: Node<'vec3'>; y: Node<'vec3'> }) {
  const bodyToScene = uniform(turn)
  const near = fromEye(turn).toVar()
  // Laid flat on the side of a cube that the point is under.
  // shortcut: the waves do not meet along the cube's edges, blend the sides if anyone sails there.
  const side = attribute<'vec3'>('up', 'vec3').abs().toVar()
  const [onX, onY] = [side.x.greaterThan(side.y.max(side.z)), side.y.greaterThan(side.z)]
  const flat = (v: Node<'vec3'>) => select(onX, v.yz, select(onY, v.xz, v.xy))
  // By hand, as this is only worked out where there is water, and a card compares neighbouring pixels to know.
  const [nextX, nextY] = [flat(nearStep.x).toVar(), flat(nearStep.y).toVar()]
  const away = near.length().toVar()
  let slope: Node<'vec2'> = vec2(0)
  let unseen: Node<'float'> = float(0)
  WAVE_LAYERS.forEach(({ size, steepness }, layer) => {
    const sample = texture(waveTexture(), flat(near.div(size).add(uniform(water.offsets[layer])))).grad(nextX.div(size), nextY.div(size)).toVar()
    // From afar a pixel holds whole repeats, whose average is known, and their place is too large a number to look up.
    const seen = away.div(size).smoothstep(FADING[0], FADING[1]).oneMinus().toVar()
    slope = slope.add(sample.xy.mul(seen.mul(steepness)))
    unseen = unseen.add(mix(1, sample.z.sub(sample.xy.dot(sample.xy)).max(0), seen).mul(steepness ** 2))
  })
  const s = slope.toVar()
  const body = select(onX, vec3(0, s.x, s.y), select(onY, vec3(s.x, 0, s.y), vec3(s, 0)))
  return { slope: bodyToScene.mul(vec4(body, 0)).xyz, unseen }
}

/**
 * Adds the sky and the sun that water reflects to its own colour, `lit`.
 * The sun is spread over the slopes of waves too small to see, after Cox and Munk, so that one formula gives
 * sparkles nearby and the wide glint seen from orbit. Dry land skips it all.
 */
export function reflectOnWater(lit: Node<'vec3'>, { relief, ...from }: Reflection): Node<'vec3'> {
  return Fn(() => {
    const seen = vec3(lit).toVar()
    // Worked out before the branch, as what comes after it needs them too.
    const [water, depth, sunlight, sky] = [from.water, from.depth, from.sunlight, from.sky].map((node) => node.toVar())
    const up = from.up.toVar()
    const near = relief && fromEye(relief.turn).toVar()
    const nearStep = near && { x: near.dFdx().toVar(), y: near.dFdy().toVar() }
    If(water.greaterThan(0), () => {
      seen.assign(reflected(seen, { water, depth, up, sunDirection: from.sunDirection, sunlight, sky, relief }, nearStep))
    })
    return seen
  })() as unknown as Node<'vec3'>
}

interface Reflection {
  /** How much of each point is water. */
  water: Node<'float'>
  depth: Node<'float'>
  up: Node<'vec3'>
  sunDirection: Node<'vec3'>
  /** How much of the sun is not hidden. */
  sunlight: Node<'float'>
  /** How bright the sky is. */
  sky: Node<'float'>
  relief?: Relief
}

function reflected(lit: Node<'vec3'>, { water, depth, up, sunDirection, sunlight, sky, relief }: Reflection, nearStep?: Parameters<typeof wavesAt>[1]): Node<'vec3'> {
  const view = cameraPosition.sub(positionWorld).normalize().toVar()
  let slope: Node<'vec3'> = vec3(0)
  let rough: Node<'float'> = float(FINEST_RIPPLES + WAVE_LAYERS.reduce((sum, { steepness }) => sum + steepness ** 2, 0))
  if (relief && nearStep) {
    const waves = wavesAt(relief, nearStep)
    const calm = mix(0.4, 1, depth.smoothstep(0, 6))
    const level = waves.slope.sub(up.mul(waves.slope.dot(up)))
    slope = level.mul(calm).toVar()
    rough = waves.unseen.mul(calm.mul(calm)).add(FINEST_RIPPLES).toVar()
  }

  // Seen along the water, waves face the eye, which dims what they mirror.
  const normal = up.sub(slope).normalize().toVar()
  const facing = view.dot(normal).saturate().toVar()
  const mirrored = facing.oneMinus().pow(5).mul(0.98).div(rough.pow(0.75).mul(22.7).add(1)).add(0.02)
  const upward = normal.mul(facing.mul(2)).sub(view).dot(up).saturate()
  // shortcut: two fixed colours for Earth's sky, read the atmosphere's own when sunsets should show in the water.
  const skyLight = mix(vec3(0.5, 0.63, 0.76), vec3(0.1, 0.22, 0.45), upward.sqrt()).mul(sky)

  const half = view.add(sunDirection).normalize().toVar()
  const upright = half.dot(up).max(0.05).toVar()
  const miss = half.div(upright).sub(up).add(slope).toVar()
  const share = exp(miss.dot(miss).div(rough).negate()).div(rough)
  const mirror = view.dot(half).saturate().oneMinus().pow(5).mul(0.98).add(0.02)
  const height = up.dot(sunDirection)
  // Seen along the water, waves also hide each other, hence more than the plain cosine of the view.
  const mirroredSun = share.mul(mirror).div(upright.pow(4).mul(view.dot(up).max(0).add(0.4)).mul(4)).toVar()
  const glint = mirroredSun.mul(BRIGHTEST).div(mirroredSun.add(BRIGHTEST)).mul(sunlight).mul(height.smoothstep(-0.01, 0.03))
  const sun = mix(vec3(1, 0.5, 0.2), vec3(1, 0.96, 0.9), height.smoothstep(0, 0.3))
  return mix(lit, skyLight, mirrored.mul(water)).add(sun.mul(glint.mul(water)))
}
