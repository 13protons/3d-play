import { useMissionStore } from '../state/mission'

/** Objective line while flying, with the ways on from here once the craft has landed; a dialog after a crash. */
export function MissionPanel({ onRetry, onExit }: { onRetry: () => void; onExit: () => void }) {
  const mission = useMissionStore((s) => s.mission)
  const status = useMissionStore((s) => s.status)
  if (!mission) return null

  const failed = status === 'failed'
  const success = status === 'success'
  const color = success ? '#9cff8f' : failed ? '#ff7777' : '#9cd8ff'
  return (
    <div
      role="status"
      style={{
        position: 'absolute',
        top: failed ? '30%' : 16,
        left: '50%',
        transform: 'translateX(-50%)',
        padding: failed ? 24 : '6px 14px',
        background: 'rgba(5, 13, 24, 0.85)',
        border: `1px solid ${color}`,
        borderRadius: 6,
        color: 'white',
        fontFamily: 'monospace',
        fontSize: 13,
        textAlign: 'center',
        // The flight goes on under the banner.
        pointerEvents: failed ? 'auto' : 'none',
        zIndex: 10,
      }}
    >
      <div style={{ color, fontSize: failed ? 20 : 13 }}>
        {success ? `Mission complete: ${mission.title}` : failed ? 'Mission failed' : mission.title}
      </div>
      {failed && <div style={{ margin: '8px 0 16px' }}>The craft was destroyed on impact.</div>}
      {status !== 'active' && (
        <div style={{ display: 'flex', gap: 12, justifyContent: 'center', marginTop: 6 }}>
          <button type="button" onClick={onRetry} style={{ pointerEvents: 'auto' }}>{success ? 'Fly again' : 'Try again'}</button>
          <button type="button" onClick={onExit} style={{ pointerEvents: 'auto' }}>Exit to Menu</button>
        </div>
      )}
    </div>
  )
}
