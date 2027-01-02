import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { ManeuverDeltaV } from '../sim/maneuverNode'

const GOLD = '#ffcc00'
const RED = '#ff7777'
const DIM = 'rgba(255,255,255,0.6)'
const STEPS = [1, 10, 100]
const AXES: { key: keyof ManeuverDeltaV; label: string }[] = [
  { key: 'prograde', label: 'Prograde' },
  { key: 'normal', label: 'Normal' },
  { key: 'radial', label: 'Radial' },
]

interface ManeuverPanelProps {
  /** Seconds until the engine should light; negative once that has passed. */
  burnStartsIn: number
  /** Null when the craft has no working engine. */
  burnSeconds: number | null
  deltaV: ManeuverDeltaV
  /** m/s already burned toward the node. */
  delivered: number
  /** m/s the remaining fuel can deliver. */
  available: number | null
  pass: { name: string; altitude: number; seconds: number } | null
  /** Moon the planner can aim for, if any. */
  target: string | null
  /** Undefined when it is too late to warp. */
  onWarp?: () => void
  onFindWindow: () => void
  onNudge: (seconds: number) => void
  onAdjust: (axis: keyof ManeuverDeltaV, delta: number) => void
  onClear: () => void
}

export function ManeuverPanel(props: ManeuverPanelProps) {
  const { burnStartsIn, burnSeconds, deltaV, delivered, available, pass, target } = props
  const total = Math.hypot(deltaV.prograde, deltaV.normal, deltaV.radial)
  const remaining = Math.max(0, total - delivered)
  const burning = delivered > 0
  const shortOfFuel = available !== null && remaining > available
  const [step, setStep] = useState(10)
  // A planned burn is ready to fly; an empty node still needs its numbers.
  const [adjusting, setAdjusting] = useState(total === 0)
  const showAdjust = adjusting && !burning

  return (
    <section aria-label="Maneuver" style={panelStyle}>
      <Row>
        <span style={{ color: GOLD, fontWeight: 'bold' }}>MANEUVER</span>
        <button type="button" aria-label="Delete maneuver" onClick={props.onClear} style={{ ...bareButton, color: RED, fontSize: 14 }}>×</button>
      </Row>

      <Row>
        <span style={{ color: DIM }}>{burning ? 'Burn left' : burnStartsIn >= 0 ? 'Burn in' : 'Burn late'}</span>
        <span style={{ fontSize: 16, color: !burning && burnStartsIn < 0 ? RED : 'white' }}>
          {burning ? duration(burnSeconds) : duration(Math.abs(burnStartsIn))}
        </span>
      </Row>

      <div role="progressbar" aria-label="Burn progress" aria-valuenow={Math.round(total ? (100 * delivered) / total : 0)} style={{ height: 3, margin: '4px 0', borderRadius: 2, background: 'rgba(255,255,255,0.15)' }}>
        <div style={{ height: '100%', borderRadius: 2, background: GOLD, width: `${total ? Math.min(100, (100 * delivered) / total) : 0}%` }} />
      </div>
      <Row>
        <span style={{ color: GOLD }}>{number(remaining)} m/s</span>
        {!burning && <span style={{ color: DIM }}>{duration(burnSeconds)} burn</span>}
      </Row>
      {shortOfFuel && <div style={{ color: RED }}>Fuel for only {number(available)} m/s</div>}

      {pass && (
        <Row>
          <span style={{ color: DIM }}>{pass.name}</span>
          <span>
            <span style={{ color: pass.altitude <= 0 ? RED : GOLD }}>{pass.altitude <= 0 ? 'impact' : `${number(pass.altitude / 1000)} km`}</span>
            <span style={{ color: DIM }}> {duration(pass.seconds)}</span>
          </span>
        </Row>
      )}

      {!burning && (
        <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
          {props.onWarp && <button type="button" onClick={props.onWarp} style={{ ...button, flex: 1, borderColor: GOLD }}>Warp</button>}
          {target && <button type="button" title={`Find the next ${target} window`} onClick={props.onFindWindow} style={{ ...button, flex: 1 }}>Replan</button>}
          <button type="button" aria-expanded={showAdjust} onClick={() => setAdjusting(!adjusting)} style={{ ...button, flex: 1, background: showAdjust ? 'rgba(255,255,255,0.2)' : button.background }}>Adjust</button>
        </div>
      )}

      {showAdjust && (
        <div style={{ marginTop: 8, display: 'grid', gap: 4 }}>
          <Row>
            <span style={{ color: DIM }}>Step</span>
            <span style={{ display: 'flex', gap: 4 }}>
              {STEPS.map((s, i) => (
                <button key={s} type="button" aria-pressed={s === step} data-sound="note" data-step={i} onClick={() => setStep(s)} style={{ ...button, width: 34, color: s === step ? GOLD : 'white', borderColor: s === step ? GOLD : 'rgba(255,255,255,0.2)' }}>{s}</button>
              ))}
            </span>
          </Row>
          <Stepper label="Time" value="sec" step={step} onStep={props.onNudge} />
          {AXES.map(({ key, label }) => (
            <Stepper key={key} label={label} value={number(deltaV[key], 1)} active={deltaV[key] !== 0} step={step} onStep={(d) => props.onAdjust(key, d)} />
          ))}
        </div>
      )}
    </section>
  )
}

function Row({ children }: { children: ReactNode }) {
  return <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>{children}</div>
}

function Stepper({ label, value, active, step, onStep }: { label: string; value: string; active?: boolean; step: number; onStep: (delta: number) => void }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 24px 56px 24px', alignItems: 'center', gap: 4 }}>
      <span style={{ color: DIM }}>{label}</span>
      <HoldButton label={`${label} minus ${step}`} onAction={() => onStep(-step)}>−</HoldButton>
      <span style={{ textAlign: 'center', color: active ? GOLD : DIM }}>{value}</span>
      <HoldButton label={`${label} plus ${step}`} onAction={() => onStep(step)}>+</HoldButton>
    </div>
  )
}

const HOLD_DELAY_MS = 250
const HOLD_INTERVAL_MS = 60

/** Fires once on press, then repeats while held. */
function HoldButton({ label, onAction, children }: { label: string; onAction: () => void; children: ReactNode }) {
  const action = useRef(onAction)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    action.current = onAction
  })
  const stop = () => clearTimeout(timer.current)
  const repeat = () => {
    action.current()
    timer.current = setTimeout(repeat, HOLD_INTERVAL_MS)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <button
      type="button"
      aria-label={label}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        stop()
        action.current()
        timer.current = setTimeout(repeat, HOLD_DELAY_MS)
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onBlur={stop}
      // Keyboard and screen-reader presses arrive as a click with no pointer.
      onClick={(event) => event.detail === 0 && action.current()}
      style={button}
    >
      {children}
    </button>
  )
}

function number(value: number, decimals = 0): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

/** The two largest units, e.g. "4d 3h" or "1m 10s". */
function duration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—'
  const s = Math.floor(seconds)
  if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${s}s`
}

const panelStyle: CSSProperties = {
  boxSizing: 'border-box',
  width: 200,
  padding: 10,
  background: 'rgba(0,0,0,0.6)',
  border: '1px solid rgba(255,204,0,0.4)',
  borderRadius: 4,
  color: 'white',
  fontFamily: 'monospace',
  fontSize: 12,
  lineHeight: 1.5,
  pointerEvents: 'auto',
}

const button: CSSProperties = {
  background: 'rgba(255,255,255,0.08)',
  color: 'white',
  border: '1px solid rgba(255,255,255,0.2)',
  borderRadius: 3,
  height: 22,
  padding: 0,
  cursor: 'pointer',
  fontFamily: 'monospace',
  fontSize: 11,
}

const bareButton: CSSProperties = { background: 'none', border: 'none', padding: '0 2px', cursor: 'pointer', fontFamily: 'monospace' }
