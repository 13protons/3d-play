import { expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ClockTrouble } from '../ClockTrouble'

const state = vi.hoisted(() => ({ waitingForTerrain: false, flightFailed: false }))
const ground = vi.hoisted(() => ({ inTrouble: false }))
vi.mock('../../state/trajectories', () => ({ useTrajectoriesStore: (select: (s: typeof state) => unknown) => select(state) }))
vi.mock('../../state/terrain', () => ({ isGroundInTrouble: () => ground.inTrouble }))

it.each([
  [{ waiting: true, inTrouble: true, failed: false }, 'The ground is not loading'],
  [{ waiting: true, inTrouble: false, failed: false }, ''],
  // Trouble with ground that nothing waits for is no news to a player.
  [{ waiting: false, inTrouble: true, failed: false }, ''],
  [{ waiting: false, inTrouble: false, failed: true }, 'The flight has stopped working'],
])('%o says "%s"', ({ waiting, inTrouble, failed }, text) => {
  Object.assign(state, { waitingForTerrain: waiting, flightFailed: failed })
  ground.inTrouble = inTrouble
  const markup = renderToStaticMarkup(<ClockTrouble />)
  if (text) expect(markup).toContain(text)
  else expect(markup).toBe('')
})
