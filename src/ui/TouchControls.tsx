import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useInputStore } from '../state/input'
import { useTrajectoriesStore } from '../state/trajectories'
import { steeringFor } from './steering'
import { TOUCH_DIAMETER } from './useTouch'

/** Lies over the navball (190 by 180 px): drag on the ball to bring the nose that way, hold the buttons on its rim for throttle. */
export function NavballTouch() {
  const canStage = useTrajectoriesStore((s) => !!s.vehicleControls[s.playerVehicleId]?.canStage)
  return (
    <div className="touch-controls">
      <SteeringPad />
      <TouchKey press="z" label="More throttle" style={{ ...rim, top: -6 }}>+</TouchKey>
      <TouchKey press="x" label="Less throttle" style={{ ...rim, left: 189, top: 33 }}>−</TouchKey>
      <TouchKey press=" " label="Stage" disabled={!canStage} style={{ ...rim, left: 212, top: 128 }}>
        <svg width="22" height="22" viewBox="-12 -12 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
          <path d="M-6 0 L0 -9 L6 0 Z M-6 4 H6 M-6 9 H6" />
        </svg>
      </TouchKey>
    </div>
  )
}

function SteeringPad() {
  const start = useRef<[number, number]>([0, 0])
  const [drag, setDrag] = useState<[number, number] | null>(null)
  const steer = (dx: number, dy: number) => {
    useInputStore.getState().push({ type: 'set-attitude', ...steeringFor(dx, dy), roll: 0, simTime: useTrajectoriesStore.getState().simTime })
  }
  return (
    <div
      aria-hidden="true"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = [event.clientX, event.clientY]
        setDrag([0, 0])
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        const moved: [number, number] = [event.clientX - start.current[0], event.clientY - start.current[1]]
        setDrag(moved)
        steer(...moved)
      }}
      onLostPointerCapture={() => {
        setDrag(null)
        steer(0, 0)
      }}
      style={{ position: 'absolute', left: 10, top: 5, width: 170, height: 170, borderRadius: '50%', pointerEvents: 'auto' }}
    >
      {drag && <SteeringMark {...steeringFor(...drag)} />}
    </div>
  )
}

/** How hard the craft is being steered, and which way. */
function SteeringMark({ pitch, yaw }: { pitch: number; yaw: number }) {
  return (
    <svg width="170" height="170" viewBox="-85 -85 170 170">
      <line x2={yaw * 60} y2={pitch * 60} stroke="#ffc260" strokeWidth="3" strokeLinecap="round" />
      <circle cx={yaw * 60} cy={pitch * 60} r="9" fill="rgba(255,194,96,0.5)" stroke="#ffc260" strokeWidth="2" />
    </svg>
  )
}

/** Presses a flight key for as long as it is held, so touch and keyboard share one set of controls. */
export function TouchKey({ press, label, disabled, style, children }: { press: string; label: string; disabled?: boolean; style?: CSSProperties; children: ReactNode }) {
  const send = (type: 'keydown' | 'keyup') => window.dispatchEvent(new KeyboardEvent(type, { key: press }))
  return (
    <button
      type="button"
      aria-label={label}
      data-sound="none"
      disabled={disabled}
      // Not on click: phones send none while another finger is down.
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        send('keydown')
      }}
      // Comes after both a lifted and a cancelled touch.
      onLostPointerCapture={() => send('keyup')}
      // A screen reader presses with a click alone.
      onClick={(event) => {
        if (event.detail !== 0) return
        send('keydown')
        send('keyup')
      }}
      style={{ ...key, opacity: disabled ? 0.4 : 1, ...style }}
    >
      {children}
    </button>
  )
}

/** On the navball's right rim, as big as the autopilot buttons they mirror and clear of the status badges. */
const rim: CSSProperties = { position: 'absolute', left: 177, width: TOUCH_DIAMETER, height: TOUCH_DIAMETER, borderRadius: '50%' }

const key: CSSProperties = {
  display: 'grid',
  placeItems: 'center',
  padding: 0,
  background: 'rgba(5,8,18,0.6)',
  border: '1px solid rgba(156,216,255,0.5)',
  borderRadius: 8,
  color: 'white',
  fontFamily: 'monospace',
  fontSize: 20,
  pointerEvents: 'auto',
}
