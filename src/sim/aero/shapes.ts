/** The triangles of a craft as it flies in each of its stages. */
import { BoxGeometry, ConeGeometry, CylinderGeometry, Matrix4, Mesh, Object3D, Vector3 } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { partMeshUrl } from '../../render/partMesh'
import type { PartInstance } from '../types'
import { resolvePartTransforms } from '../vehicle/aggregation'
import type { PartDefinition, PartRender } from '../vehicle/parts'

export interface CraftShape { stage: number; triangles: Float32Array<ArrayBuffer> }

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
  // Every number up to the last, as a craft passes through those that no part has.
  return Array.from({ length: Math.max(0, ...active.map(({ stage }) => stage)) + 1 }, (_, stage) => {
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

/** Loads the craft's parts for `stageShapes`, the current stage first. */
export async function craftShapes(parts: PartInstance[], partDefs: [string, PartDefinition][]): Promise<CraftShape[]> {
  // Fins are worked out as they fly (see fins.ts), and would count twice.
  const seen = partDefs.filter(([, { modules }]) => !modules.some(({ kind }) => kind === 'fin'))
  const shapes = await Promise.all(seen.map(async ([id, def]) => [id, await shapeOf(def)] as const))
  return stageShapes(parts, new Map(shapes)).filter(({ triangles }) => triangles.length > 0)
}
