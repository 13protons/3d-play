import { HalfFloatType, Vector2 } from 'three'
import { NodeUpdateType, type Node, type TextureNode } from 'three/webgpu'
import { float, luminance, max, mix, rtt, smoothstep, uniform, uv, vec2, vec4 } from 'three/tsl'
import { NO_DEPTH } from './webgpuRenderer'

type Rtt = ReturnType<typeof rtt> & { updateBeforeType: string }

/** How much brighter than white a thing is before it glares. */
const THRESHOLD = 2
/** Each blurred picture is half the size of the one before, the first a quarter of the screen's: reach of its blur in its own pixels, and strength. */
const LEVELS = [[10, 0.67], [14, 0.48], [18, 0.58], [22, 0.67]] as const

/** Offsets and weights of a Gaussian blur, two pixels to a sample, as the sampler blends neighbours for free. */
export function blurSamples(reach: number): Array<[offset: number, weight: number]> {
  const sigma = reach / 3
  const weigh = (i: number) => Math.exp(-0.5 * (i / sigma) ** 2)
  const samples: Array<[number, number]> = [[0, 1]]
  for (let i = 1; i < reach; i += 2) {
    const [near, far] = [weigh(i), weigh(i + 1)]
    const at = i + far / (near + far)
    samples.push([at, near + far], [-at, near + far])
  }
  const total = samples.reduce((sum, [, weight]) => sum + weight, 0)
  return samples.map(([offset, weight]) => [offset, weight / total])
}

/**
 * The glow around anything very bright, to add to the picture. It does what three's `bloom` does with fewer and smaller
 * pictures, and works out the haze for a quarter as many pixels. `haze` puts the air over a colour at a depth.
 */
export function buildGlare(scene: TextureNode, depth: TextureNode, haze: ((scene: Node, depth: Node) => Node) | null) {
  const screenPixel = uniform(new Vector2())
  const all: Array<{ target: Rtt; divide: number }> = []
  const picture = (node: Node, divide: number) => {
    const target = rtt(node, 1, 1, { type: HalfFloatType, ...NO_DEPTH }) as unknown as Rtt
    // Once a frame, however many others read it.
    target.updateBeforeType = NodeUpdateType.FRAME
    all.push({ target, divide })
    return target
  }

  // All sixteen pixels under each of these, so that small bright things do not flicker.
  const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, y]) => uv().add(screenPixel.mul(vec2(x, y))))
  const color = corners.map((at) => vec4(scene.sample(at))).reduce((sum, c) => sum.add(c) as typeof sum).mul(0.25)
  // The nearest thing under it (depth is reversed wherever there is air), as the sky behind would hide it.
  const seen = haze ? vec4(haze(color, corners.map((at) => float(depth.sample(at).r)).reduce((a, b) => max(a, b) as unknown as typeof a)) as Node<'vec4'>) : color
  const shared = seen.toVar()
  let from = picture(mix(vec4(0), shared, smoothstep(THRESHOLD, THRESHOLD + 0.01, luminance(shared.rgb))), 4)

  let glare = vec4(0) as Node<'vec4'>
  LEVELS.forEach(([reach, strength], i) => {
    const divide = 4 * 2 ** i
    for (const [x, y] of [[1, 0], [0, 1]]) {
      const source = from
      const step = screenPixel.mul(divide).mul(vec2(x, y))
      from = picture(blurSamples(reach).map(([offset, weight]) => vec4(source.sample(uv().add(step.mul(offset)))).mul(weight)).reduce((sum, c) => sum.add(c) as typeof sum), divide)
    }
    glare = glare.add(vec4(from as unknown as Node<'vec4'>).mul(strength)) as Node<'vec4'>
  })

  return {
    node: glare,
    setSize(width: number, height: number) {
      screenPixel.value.set(1 / width, 1 / height)
      for (const { target, divide } of all) target.setSize(Math.ceil(width / divide), Math.ceil(height / divide))
    },
    dispose() {
      for (const { target } of all) target.renderTarget?.dispose()
    },
  }
}
