import { InstancedBufferGeometry, LOD, Mesh } from 'three'
import type { Object3D } from 'three'

/**
 * Has the next frame draw each hidden mesh under `root` that is not in `known` yet, but no copies of it: that shows
 * nothing, yet makes the graphics card's program for it. Gives what puts all back after that frame.
 */
export function warm(root: Object3D, known: WeakSet<Object3D>): () => void {
  const back: Array<() => void> = []
  const show = (object: Object3D) => {
    if (object.visible) return
    object.visible = true
    back.push(() => void (object.visible = false))
  }
  const look = (object: Object3D, hidden: boolean) => {
    hidden ||= !object.visible
    if (object instanceof Mesh && !known.has(object)) {
      known.add(object)
      if (hidden) {
        for (let above: Object3D | null = object; above; above = above.parent) {
          // It would hide its other versions again while the frame is drawn.
          if (above instanceof LOD && above.autoUpdate) {
            above.autoUpdate = false
            back.push(() => void (above.autoUpdate = true))
          }
        }
        const counted: { count?: number; instanceCount?: number } = object
        const geometry = object.geometry instanceof InstancedBufferGeometry ? object.geometry : null
        const [count, instances, culled] = [counted.count, geometry?.instanceCount, object.frustumCulled]
        counted.count = 0
        if (geometry) geometry.instanceCount = 0
        object.frustumCulled = false
        back.push(() => {
          counted.count = count
          if (geometry) geometry.instanceCount = instances!
          object.frustumCulled = culled
        })
        for (let above: Object3D | null = object; above && above !== root.parent; above = above.parent) show(above)
      }
    }
    for (const child of object.children) look(child, hidden)
  }
  look(root, false)
  // The other way round, as meshes can share a geometry.
  return () => back.reverse().forEach((undo) => undo())
}
