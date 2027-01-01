/** Loads and measures a craft, one stage after another, with the graphics card if there is one. */
import type { PartInstance } from '../types'
import type { PartDefinition } from '../vehicle/parts'
import { measure } from './measure'
import { measureGpu } from './measureGpu'
import { savedOr } from './saved'
import { craftShapes } from './shapes'

export interface Craft { parts: PartInstance[]; partDefs: [string, PartDefinition][] }
export interface AirTable { stage: number; table: Float32Array<ArrayBuffer> }

/** Not opened yet, or null if there is none to use. */
let device: GPUDevice | null | undefined

async function openDevice(): Promise<GPUDevice | null> {
  const adapter = await navigator.gpu?.requestAdapter()
  return await adapter?.requestDevice() ?? null
}

async function measured(triangles: Float32Array<ArrayBuffer>): Promise<Float32Array<ArrayBuffer>> {
  device = device === undefined ? await openDevice().catch(() => null) : device
  if (device) {
    try {
      return await measureGpu(device, triangles)
    } catch (error) {
      console.warn('The graphics card could not measure the craft; the processor does it.', error)
      device = null
    }
  }
  return measure(triangles)
}

onmessage = async ({ data: { parts, partDefs } }: MessageEvent<Craft>) => {
  try {
    for (const { stage, triangles } of await craftShapes(parts, partDefs)) {
      const table = await savedOr(triangles, () => measured(triangles))
      postMessage({ stage, table } satisfies AirTable, { transfer: [table.buffer] })
    }
  } catch (error) {
    console.error('The craft could not be measured, and keeps its simple drag:', error)
  }
  device?.destroy()
  close()
}
