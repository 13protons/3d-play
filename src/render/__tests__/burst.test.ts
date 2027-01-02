import { Mesh } from 'three'
import { expect, it } from 'vitest'
import type { PartInstance } from '../../sim/types'
import type { PartDefinition } from '../../sim/vehicle/parts'
import { BURST_LIFE, burst, jointOf } from '../burst'

it('shows from the moment the stages part until the gas is gone, and not when time goes back', () => {
  const mesh = new Mesh()
  expect([-1, 0, 1, BURST_LIFE, 100].map((age) => (burst(mesh, 1.5, age, 1, 1), mesh.visible))).toEqual([false, true, true, false, false])
})

it('sits at the joint of a piece that was dropped from the side', () => {
  const part = (instanceId: string, parentInstanceId: string | null, localPosition: [number, number, number], active: boolean) =>
    ({ instanceId, defId: 'tank', parentInstanceId, parentAttachPointId: null, myAttachPointId: 'side', localPosition, localRotation: [0, 0, 0, 1], stage: 0, active }) as unknown as PartInstance
  const tank = { id: 'tank', attachPoints: [{ id: 'side', position: [-1, 0, 0], normal: [-1, 0, 0], width: 2 }] } as unknown as PartDefinition
  const joint = jointOf([part('core', null, [0, 0, 0], false), part('booster', 'core', [3, 0, 2], true), part('tip', 'booster', [0, 0, 5], true)], new Map([['tank', tank]]))
  expect(joint?.at).toEqual([2, 0, 2])
  expect(joint?.radius).toBe(1.5)
})
