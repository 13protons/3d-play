import { useState } from 'react'
import { useMissionStore } from '../state/mission'

/** Objective line while flying; result dialog once the mission is decided. */
export function MissionPanel({ onRetry, onExit }: { onRetry: () => void; onExit: () => void }) {
  const mission = useMissionStore((s) => s.mission)
  const status = useMissionStore((s) => s.status)
  const [dismissed, setDismissed] = useState(false)
  if (!mission) return null

  const success = status === 'success'
  const color = success ? '#9cff8f' : status === 'failed' ? '#ff7777' : '#9cd8ff'
  const showResult = status !== 'active' && !dismissed
  return (
    <div
      role="status"
      style={{
        position: 'absolute',
        top: showResult ? '30%' : 16,
        left: '50%',
        transform: 'translateX(-50%)',
        padding: showResult ? 24 : '6px 14px',
        background: 'rgba(5, 13, 24, 0.85)',
        border: `1px solid ${color}`,
        borderRadius: 6,
        color: 'white',
        fontFamily: 'monospace',
        fontSize: 13,
        textAlign: 'center',
        pointerEvents: showResult ? 'auto' : 'none',
        zIndex: 10,
      }}
    >
      <div style={{ color, fontSize: showResult ? 20 : 13 }}>
        {status === 'active' ? mission.title : success ? 'Mission complete' : 'Mission failed'}
      </div>
      {showResult && (
        <>
          <div style={{ margin: '8px 0 16px' }}>
            {success ? `${mission.title}: done.` : 'The craft was destroyed on impact.'}
          </div>
          <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
            <button type="button" onClick={onRetry}>{success ? 'Fly again' : 'Try again'}</button>
            {success && <button type="button" onClick={() => setDismissed(true)}>Keep flying</button>}
            <button type="button" onClick={onExit}>Exit to Menu</button>
          </div>
        </>
      )}
    </div>
  )
}
