import { expect, it, vi } from 'vitest'
import { groundUnder } from '../terrain'

it('starts no worker to read the ground', () => {
  const Worker = vi.fn()
  vi.stubGlobal('Worker', Worker)
  expect(groundUnder('moon', [1, 0, 0])).toBeUndefined()
  expect(Worker).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})
