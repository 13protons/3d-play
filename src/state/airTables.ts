/** Has the shape a craft flies with in each of its stages measured, in a worker of its own. */
import { BoxGeometry, ConeGeometry, CylinderGeometry, Matrix4, Mesh, Object3D, Vector3 } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { partMeshUrl } from '../render/partMesh'
import type { CraftShape } from '../sim/aero/worker'
import type { PartInstance } from '../sim/types'
import { resolvePartTransforms } from '../sim/vehicle/aggregation'
import type { PartDefinition, PartRender } from '../sim/vehicle/parts'

/** The triangles of everything in an object, in its own frame: nine numbers each. */
export function trianglesOf(object: Object3D): number[] {
  object.updateMatrixWorld(true)
  const found: number[] = []
  const corner = new Vector3()
  object.traverse((child) => {
    if (!(child instanceof Mesh)) return
    const { position } = child.geometry.attributes
    const { index } = child.geometry
    for (let i = 0; i < (index ?? position).count; i++) {
      corner.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(child.matrixWorld)
      found.push(corner.x, corner.y, corner.z)
    }
  })
  return found
}

/** As Vessel.tsx draws a part without a mesh. */
function plainShape({ shape, radius = 1.5, length = 4 }: Partial<PartRender>): Object3D {
  const mesh = new Mesh(shape === 'box' ? new BoxGeometry(radius * 2, length, radius * 2)
    : shape === 'cone' ? new ConeGeometry(radius, length, 16)
      : new CylinderGeometry(radius, radius, length, 16))
  mesh.rotation.x = Math.PI / 2
  return new Object3D().add(mesh)
}

async function shapeOf({ meshId, render = {} }: Pick<PartDefinition, 'meshId'> & { render?: Partial<PartRender> }): Promise<number[]> {
  // The view then draws the plain shape too, and says so.
  const loaded = meshId ? await new GLTFLoader().loadAsync(partMeshUrl(meshId)).catch(() => null) : null
  return trianglesOf(loaded?.scene ?? plainShape(render))
}

/** The craft as each stage leaves it: everything of that stage and later ones. `shapes` has each part's triangles by its definition. */
export function stageShapes(parts: PartInstance[], shapes: Map<string, number[]>): CraftShape[] {
  const places = resolvePartTransforms(parts)
  const active = parts.filter((part) => part.active)
  return [...new Set(active.map(({ stage }) => stage))].sort((a, b) => a - b).map((stage) => {
    const corners: number[] = []
    for (const part of active.filter((one) => one.stage >= stage)) {
      const place = places.get(part.instanceId)
      const shape = shapes.get(part.defId)
      if (!place || !shape) continue
      const [x, y, z] = place.position
      const [a, b, c, d, e, f, g, h, i] = place.rotation
      const matrix = new Matrix4().set(a, b, c, x, d, e, f, y, g, h, i, z, 0, 0, 0, 1)
      const corner = new Vector3()
      for (let k = 0; k < shape.length; k += 3) {
        corner.fromArray(shape, k).applyMatrix4(matrix)
        corners.push(corner.x, corner.y, corner.z)
      }
    }
    return { stage, triangles: Float32Array.from(corners) }
  })
}

/** Calls `onTable` for each stage once it is measured, the current one first. Returns how to stop. */
export function measureCraft(parts: PartInstance[], partDefs: [string, PartDefinition][], onTable: (stage: number, table: Float32Array<ArrayBuffer>) => void): () => void {
  let stopped = false
  let worker: Worker | null = null
  // Fins are worked out as they fly (see aero/fins.ts), and would count twice.
  const seen = partDefs.filter(([, { modules }]) => !modules.some(({ kind }) => kind === 'fin'))
  void Promise.all(seen.map(async ([id, def]) => [id, await shapeOf(def)] as const)).then((shapes) => {
    if (stopped) return
    const stages = stageShapes(parts, new Map(shapes)).filter(({ triangles }) => triangles.length > 0)
    let left = stages.length
    if (!left) return
    worker = new Worker(new URL('../sim/aero/worker.ts', import.meta.url), { type: 'module' })
    worker.onerror = (error) => console.error('The craft could not be measured, and keeps its simple drag:', error.message)
    worker.onmessage = ({ data }: MessageEvent<{ stage: number; table: Float32Array<ArrayBuffer> }>) => {
      onTable(data.stage, data.table)
      if (--left === 0) worker?.terminate()
    }
    worker.postMessage(stages, stages.map(({ triangles }) => triangles.buffer))
  }).catch((error: unknown) => console.error('The craft could not be measured, and keeps its simple drag:', error))
  return () => {
    stopped = true
    worker?.terminate()
  }
}
