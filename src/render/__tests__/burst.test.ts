import { expect, it } from 'vitest'
import { BURST_LIFE, buildBurst } from '../burst'

it('shows from the moment the stages part until the gas is gone, and not when time goes back', () => {
  const { update } = buildBurst(1.5)
  expect([-1, 0, 1, BURST_LIFE, 100].map((age) => update(age, 1, 1))).toEqual([false, true, true, false, false])
})
