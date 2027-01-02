/** A section is what holds together when every decoupler has cut. Its engines burn only the fuel of its own tanks. */
import type { PartInstance } from '../types'
import type { PartDefinition } from './parts'

/** Those of two joined parts that cut the joint between them. */
export function cuttersOf(part: PartInstance, parent: PartInstance, defs: ReadonlyMap<string, PartDefinition>): PartInstance[] {
  const cuts = ({ defId }: PartInstance, face: string | null) => defs.get(defId)?.modules.some((mod) => mod.kind === 'decoupler' && mod.cuts === face)
  return [...(cuts(part, part.myAttachPointId) ? [part] : []), ...(cuts(parent, part.parentAttachPointId) ? [parent] : [])]
}

/** The section of each part, named after the part of it nearest to the root. */
export function sectionsOf(parts: PartInstance[], defs: ReadonlyMap<string, PartDefinition>): Map<string, string> {
  const byId = new Map(parts.map((part) => [part.instanceId, part]))
  const nearest = (part: PartInstance): string => {
    const parent = byId.get(part.parentInstanceId ?? '')
    // Parts placed without joints count as one where they drop together.
    if (!parent) return parts.find((other) => !byId.has(other.parentInstanceId ?? '') && other.stage === part.stage)!.instanceId
    // Scenes saved before the ship files may have no decouplers, only the stages in which parts drop.
    return parent.stage !== part.stage || cuttersOf(part, parent, defs).length ? part.instanceId : nearest(parent)
  }
  return new Map(parts.map((part) => [part.instanceId, nearest(part)]))
}
