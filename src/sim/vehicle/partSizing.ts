import type { PartInstance } from '../types'
import type { PartDefinition } from './parts'

export interface PartSize {
  radius: number
  length: number
}

/**
 * Bring a craft's physical dimensions in line with the sizes saved from the
 * parts sandbox (keyed by mesh id), so the simulated stack matches the meshes:
 * neighbours keep touching, ground clearance follows, and drag area scales with
 * cross-section.
 *
 * shortcut: mass, inertia and tank capacity stay as authored; derive them from
 * size once parts are meant to be balanced by their dimensions.
 */
export function applyPartSizes(
  parts: PartInstance[],
  partDefs: [string, PartDefinition][],
  sizes: Record<string, Partial<PartSize>>,
): { parts: PartInstance[]; partDefs: [string, PartDefinition][] } {
  const growth = new Map<string, number>()
  const sizedDefs = partDefs.map(([id, def]): [string, PartDefinition] => {
    const saved = def.meshId ? sizes[def.meshId] : undefined
    if (!saved || !def.render) return [id, def]
    const radius = usable(saved.radius) ?? def.render.radius
    const length = usable(saved.length) ?? def.render.length
    growth.set(id, (length ?? 0) - (def.render.length ?? 0))
    const areaScale = radius && def.render.radius ? (radius / def.render.radius) ** 2 : 1
    return [id, {
      ...def,
      ...(def.dragArea !== undefined && { dragArea: def.dragArea * areaScale }),
      render: { ...def.render, radius, length },
    }]
  })

  const defOf = new Map(parts.map((part) => [part.instanceId, part.defId]))
  const sizedParts = parts.map((part) => {
    if (!part.parentInstanceId) return part
    // Parts are centred on their origin, so each neighbour contributes half its growth.
    const shift = ((growth.get(part.defId) ?? 0) + (growth.get(defOf.get(part.parentInstanceId) ?? '') ?? 0)) / 2
    if (shift === 0) return part
    const [x, y, z] = part.localPosition
    return { ...part, localPosition: [x, y, z + Math.sign(z) * shift] as [number, number, number] }
  })
  return { parts: sizedParts, partDefs: sizedDefs }
}

function usable(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}
