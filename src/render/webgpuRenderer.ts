import { WebGPURenderer } from 'three/webgpu'

/** Backend options we may override per canvas (subset of WebGPURendererParameters). */
interface WebGPUBackendOverrides {
  /** Reversed-Z depth — far better precision across wide near/far ranges. */
  reversedDepthBuffer?: boolean
  logarithmicDepthBuffer?: boolean
  antialias?: boolean
  alpha?: boolean
}

/** For pictures drawn with `rtt` that need no depth. Its options are a render target's, which its types leave out. */
export const NO_DEPTH: object = { depthBuffer: false }

/**
 * three saves all four samples of each pixel in memory besides the picture made of them, which nothing reads. That took
 * 0.15 ms a frame.
 * shortcut: wraps the device, as three 0.183 has no setting for it; drop this once it does
 */
function forgetSamples({ backend }: WebGPURenderer): void {
  const { device } = backend as { device?: GPUDevice }
  if (!device) return
  const create = device.createCommandEncoder.bind(device)
  device.createCommandEncoder = (descriptor) => {
    const encoder = create(descriptor)
    const begin = encoder.beginRenderPass.bind(encoder)
    encoder.beginRenderPass = (pass) => {
      for (const attachment of pass.colorAttachments) if (attachment?.resolveTarget) attachment.storeOp = 'discard'
      return begin(pass)
    }
    return encoder
  }
}

/**
 * Build an R3F `<Canvas gl={...}>` factory that creates a `WebGPURenderer`.
 *
 * `forceWebGL: false` keeps the WebGPU backend where the browser supports it and
 * lets three fall back to WebGL2 automatically otherwise. The factory is async
 * because acquiring the WebGPU device (`renderer.init()`) is async — R3F awaits the
 * returned promise before mounting the scene.
 *
 * `overrides` are merged last so a canvas can opt into backend features it needs
 * (e.g. `reversedDepthBuffer` for the vehicle view's near-vehicle / far-planet
 * depth precision).
 */
export function makeWebGPURenderer(overrides: WebGPUBackendOverrides = {}) {
  // `props` is R3F's DefaultGLProps (the canvas plus resolved GL options). It's typed
  // loosely here because R3F's internal OffscreenCanvas type doesn't line up with the
  // DOM lib type at this interop seam; the canvas is always a real HTMLCanvasElement.
  return async (props: {
    canvas: unknown
    antialias?: boolean
    alpha?: boolean
  }): Promise<WebGPURenderer> => {
    const renderer = new WebGPURenderer({
      canvas: props.canvas as HTMLCanvasElement,
      antialias: props.antialias ?? true,
      alpha: props.alpha ?? true,
      forceWebGL: false,
      ...overrides,
    })
    await renderer.init()
    forgetSamples(renderer)
    // Unmounted while waiting: R3F has already cleaned up, and would mount the scene after all if this returned.
    if (!(props.canvas as HTMLCanvasElement).isConnected) {
      renderer.dispose()
      return new Promise(() => {})
    }
    // Only dispose() stops the animation loop init() started. R3F never calls it, but does call this
    // midway through its cleanup, some time after the unmount; wait for the rest of that to finish.
    return Object.assign(renderer, { forceContextLoss: () => queueMicrotask(() => renderer.dispose()) })
  }
}
