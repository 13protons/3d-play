import { useSyncExternalStore } from 'react'
import { isGroundInTrouble } from '../state/terrain'
import { useTrajectoriesStore } from '../state/trajectories'

function everyHalfSecond(look: () => void): () => void {
  const timer = setInterval(look, 500)
  return () => clearInterval(timer)
}

/** Why the sim clock stands still, if something is wrong. */
export function ClockTrouble() {
  const waiting = useTrajectoriesStore((s) => s.waitingForTerrain)
  const flightFailed = useTrajectoriesStore((s) => s.flightFailed)
  const groundInTrouble = useSyncExternalStore(everyHalfSecond, isGroundInTrouble, isGroundInTrouble)
  if (!flightFailed && !(waiting && groundInTrouble)) return null
  return (
    <div role="alert" style={{ maxWidth: 220, fontSize: 11, color: '#ff7777' }}>
      {flightFailed
        ? 'The flight has stopped working. Press Esc to exit to the menu, then start again.'
        : 'The ground is not loading. Check your connection; it keeps trying.'}
    </div>
  )
}
