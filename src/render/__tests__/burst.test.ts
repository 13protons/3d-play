import { expect, it } from 'vitest'
import type { PartInstance } from '../../sim/types'
import type { PartDefinition } from '../../sim/vehicle/parts'
import { BURST_LIFE, buildBurst, jointOf } from '../burst'

it('shows from the moment the stages part until the gas is gone, and not when time goes back', () => {
  const { update } = buildBurst(1.5)
  expect([-1, 0, 1, BURST_LIFE, 100].map((age) => update(age, 1, 1))).toEqual([false, true, true, false, false])
})

it('sits at the joint of a piece that was dropped from the side', () => {
  const part = (instanceId: string, parentInstanceId: string | null, localPosition: [number, number, number], active: boolean) =>
    ({ instanceId, defId: 'tank', parentInstanceId, parentAttachPointId: null, myAttachPointId: 'side', localPosition, localRotation: [0, 0, 0, 1], stage: 0, active }) as unknown as PartInstance
  const tank = { id: 'tank', attachPoints: [{ id: 'side', position: [-1, 0, 0], normal: [-1, 0, 0], width: 2 }] } as unknown as PartDefinition
  const joint = jointOf([part('core', null, [0, 0, 0], false), part('booster', 'core', [3, 0, 2], true), part('tip', 'booster', [0, 0, 5], true)], new Map([['tank', tank]]))
  expect(joint?.at).toEqual([2, 0, 2])
  expect(joint?.radius).toBe(1.5)
})
