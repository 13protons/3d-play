/** Has the shape a craft flies with in each of its stages measured, in a worker of its own. */
import type { AirTable, Craft } from '../sim/aero/worker'
import type { PartInstance } from '../sim/types'
import type { PartDefinition } from '../sim/vehicle/parts'

/** Calls `onTable` for each stage once it is measured, the current one first. Returns how to stop. */
export function measureCraft(parts: PartInstance[], partDefs: [string, PartDefinition][], onTable: (stage: number, table: Float32Array<ArrayBuffer>) => void): () => void {
  const worker = new Worker(new URL('../sim/aero/worker.ts', import.meta.url), { type: 'module' })
  worker.onerror = (error) => console.error('The craft could not be measured, and keeps its simple drag:', error.message)
  worker.onmessage = ({ data }: MessageEvent<AirTable>) => onTable(data.stage, data.table)
  worker.postMessage({ parts, partDefs } satisfies Craft)
  return () => worker.terminate()
}
