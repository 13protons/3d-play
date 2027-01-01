import { expect, it } from 'vitest'
import type { PartInstance } from '../../types'
import type { PartDefinition } from '../../vehicle/parts'
import { craftShapes } from '../shapes'

const def = (id: string, modules: PartDefinition['modules'] = []): [string, PartDefinition] =>
  [id, { id, dryMass: 1, inertia: [1, 0, 0, 0, 1, 0, 0, 0, 1], modules, render: { shape: 'box', radius: 1, length: 2 } } as PartDefinition]
const part = (defId: string, stage: number): PartInstance =>
  ({ instanceId: defId, defId, parentInstanceId: null, stage, active: true, localPosition: [0, 0, 0], localRotation: [0, 0, 0, 1] }) as PartInstance
const defs = [def('tank'), def('capsule'), def('fin', [{ kind: 'fin', span: 1, chord: 1 }])]
/** Numbers in the triangles of a box. */
const BOX = 12 * 9

it('leaves out fins, which are worked out as they fly', async () => {
  const shapes = await craftShapes([part('tank', 0), part('capsule', 0), part('fin', 0)], defs)
  expect(shapes.map(({ stage, triangles }) => [stage, triangles.length])).toEqual([[0, 2 * BOX]])
})

it('has a shape for a stage that no part is of, as the craft passes through it', async () => {
  const shapes = await craftShapes([part('tank', 0), part('capsule', 2)], defs)
  expect(shapes.map(({ stage, triangles }) => [stage, triangles.length])).toEqual([[0, 2 * BOX], [1, BOX], [2, BOX]])
})
