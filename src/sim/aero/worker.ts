/** Measures the shapes of a craft, one after another, with the graphics card if there is one. */
import { measure } from './measure'
import { measureGpu } from './measureGpu'

export interface CraftShape { stage: number; triangles: Float32Array<ArrayBuffer> }

async function openDevice(): Promise<GPUDevice | null> {
  const adapter = await navigator.gpu?.requestAdapter()
  return await adapter?.requestDevice() ?? null
}

onmessage = async ({ data }: MessageEvent<CraftShape[]>) => {
  let device = await openDevice().catch(() => null)
  for (const { stage, triangles } of data) {
    let table: Float32Array | null = null
    if (device) {
      table = await measureGpu(device, triangles).catch((error: unknown) => {
        console.warn('The graphics card could not measure the craft; the processor does it.', error)
        device = null
        return null
      })
    }
    table ??= measure(triangles)
    postMessage({ stage, table }, { transfer: [table.buffer] })
  }
  device?.destroy()
}
