import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTrajectoriesStore } from '../state/trajectories'
import { useCameraStore } from '../state/camera'
import { useManeuverStore } from '../state/maneuver'
import { useGraphicsStore } from '../state/graphics'
import { useModeStore } from '../state/mode'
import { useAutopilotStore } from '../state/autopilot'
import { useInputStore } from '../state/input'
import {
  anomalyAtTime,
  applyManeuverDeltaV,
  maneuverBurnDirection,
  stateAtAnomaly,
  type ManeuverDeltaV,
  type ManeuverNode,
} from '../sim/maneuverNode'
import { closestApproach, type Encounter } from '../sim/orbital/encounter'
import { stateToElements } from '../sim/orbital/kepler'
import { attitudeDiagnostics, type AttitudeAxisDiagnostic } from './attitudeDiagnostics'
import { countRender } from '../render/perfCounters'
import { useThrottledRender } from './useThrottledRender'
import { TooltipOverlay } from './Tooltip'
import type { VehicleControlMeta } from '../state/trajectories'
import { evaluateCurve, evaluateCurveVelocity } from '../sim/curves'
import { computeFlightReadout, flightTelemetryRows } from './flightReadout'
import { burnTimeForDeltaV, deltaVBudget, exhaustVelocity, massFlowRate } from '../sim/vehicle/thrust'
import { NavballCluster } from './Navball'
import { computeForceLoadRatio } from './navballInstrumentMath'
import {
  computeFlightReferenceFrame,
  rotationAxisFromAxialTilt,
} from '../sim/vehicle/referenceFrame'

const DELTA_V_AXES: { key: keyof ManeuverDeltaV; positive: string; negative: string }[] = [
  { key: 'prograde', positive: 'Pro', negative: 'Retro' },
  { key: 'normal', positive: 'Nor', negative: 'Anti' },
  { key: 'radial', positive: 'Rad+', negative: 'Rad-' },
]

/** Fixed-decimal number with thousands separators, e.g. 141000 → "141,000". */
function thousands(value: number, decimals = 0): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

function formatTime(seconds: number): string {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)

  if (d > 0) return `${d}d ${h}h ${m}m ${s}s`
  if (h > 0) return `${h}h ${m}m ${s}s`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

export function HUD() {
  countRender('HUD')
  // Chrome only — low-frequency state. The high-frequency readouts live in
  // <FlightReadouts/>, which runs on its own throttled cadence (see below) so
  // per-tick sim writes don't re-render this whole component ~300x/s.
  const warpRate = useTrajectoriesStore((s) => s.warpRate)
  const warpLimited = useTrajectoriesStore((s) => s.maxWarpRate < 100000 && s.warpRate >= s.maxWarpRate)
  const bodies = useTrajectoriesStore((s) => s.bodies)
  const vehicles = useTrajectoriesStore((s) => s.vehicles)
  const followTargetId = useCameraStore((s) => s.followTargetId)
  const activeView = useModeStore((s) => s.activeView)
  const showKeyboardShortcuts = useModeStore((s) => s.showKeyboardShortcuts)
  const targetName = bodies[followTargetId]?.name ?? vehicles[followTargetId]?.name ?? followTargetId

  return (
    <div
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        padding: 16,
        color: 'white',
        fontFamily: 'monospace',
        fontSize: 14,
        pointerEvents: 'none',
        userSelect: 'none',
      }}
    >
      <div style={{ display: 'flex', gap: 32 }}>
        <div>
          <div style={{ opacity: 0.6, fontSize: 11 }}>SIM TIME</div>
          <SimClock />
        </div>
        <div>
          <div style={{ opacity: 0.6, fontSize: 11 }}>WARP</div>
          <div>{warpRate}x</div>
          {warpLimited && <div style={{ opacity: 0.6, fontSize: 11 }}>max this close</div>}
        </div>
        <div>
          <div style={{ opacity: 0.6, fontSize: 11 }}>FOLLOWING</div>
          <div>{targetName}</div>
        </div>
        <div>
          <div style={{ opacity: 0.6, fontSize: 11 }}>VIEW</div>
          <div>{activeView.toUpperCase()}</div>
        </div>
      </div>

      <div style={{ marginTop: 12 }}>
        <DebugMenu />
      </div>

      {showKeyboardShortcuts && (
        <div style={{ marginTop: 8, opacity: 0.5, fontSize: 11 }}>
          [ / ] warp &nbsp; Z/X throttle &nbsp; Ctrl+Z full &nbsp; Ctrl+X cut &nbsp; T SAS &nbsp; M map
          &nbsp; WASD/QE reaction wheel
          &nbsp; scroll to zoom &nbsp; drag to orbit &nbsp; esc menu &nbsp; ? hide
        </div>
      )}
      <FlightReadouts />
      <TooltipOverlay />
    </div>
  )
}

/** Sim-time readout on its own low-rate cadence (text needs no more). */
function SimClock() {
  useThrottledRender(8)
  return <div>T+ {formatTime(useTrajectoriesStore.getState().getSimTime())}</div>
}

const controlBaseStyle: CSSProperties = {
  color: '#ccc',
  border: '1px solid #333',
  padding: '4px 8px',
  cursor: 'pointer',
  fontFamily: 'monospace',
  fontSize: 12,
  textAlign: 'left',
}

/** Shared style for the debug-menu items; `active` highlights toggles that are on. */
function controlStyle(active: boolean): CSSProperties {
  return { ...controlBaseStyle, background: active ? 'rgba(255,255,255,0.25)' : '#1a1a2e' }
}

/**
 * Collapses the dev controls (follow target, view, rotation axis, attitude
 * diag, perf log) behind a single menu. The toggles are store-backed, so they
 * keep their state across opens.
 */
function DebugMenu() {
  const [open, setOpen] = useState(false)
  const bodies = useTrajectoriesStore((s) => s.bodies)
  const vehicles = useTrajectoriesStore((s) => s.vehicles)
  const followTargetId = useCameraStore((s) => s.followTargetId)
  const setFollowTarget = useCameraStore((s) => s.setFollowTarget)
  const activeView = useModeStore((s) => s.activeView)
  const showRotationAxes = useModeStore((s) => s.showRotationAxes)
  const showAttitudeDiagnostics = useModeStore((s) => s.showAttitudeDiagnostics)
  const perfLogging = useModeStore((s) => s.perfLogging)
  const toggleView = useModeStore((s) => s.toggleView)
  const toggleRotationAxes = useModeStore((s) => s.toggleRotationAxes)
  const toggleAttitudeDiagnostics = useModeStore((s) => s.toggleAttitudeDiagnostics)
  const togglePerfLogging = useModeStore((s) => s.togglePerfLogging)
  const resolutionCap = useGraphicsStore((s) => s.resolutionCap)
  const cycleResolution = useGraphicsStore((s) => s.cycleResolution)

  return (
    <div style={{ position: 'relative', display: 'inline-block', pointerEvents: 'auto' }}>
      <button onClick={() => setOpen((v) => !v)} style={controlStyle(open)}>
        ☰ Debug
      </button>
      {open && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: 8,
            minWidth: 200,
            background: 'rgba(10,12,22,0.95)',
            border: '1px solid #333',
            borderRadius: 4,
            zIndex: 50,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
            <span style={{ opacity: 0.6 }}>Follow</span>
            <select
              value={followTargetId}
              onChange={(e) => setFollowTarget(e.target.value)}
              style={{ ...controlBaseStyle, flex: 1 }}
            >
              {Object.values(vehicles).length > 0 && (
                <optgroup label="Vehicles">
                  {Object.values(vehicles).map((v) => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Bodies">
                {Object.values(bodies).map((body) => (
                  <option key={body.id} value={body.id}>{body.name}</option>
                ))}
              </optgroup>
            </select>
          </div>
          <button onClick={toggleView} style={controlStyle(false)}>
            View: {activeView.toUpperCase()}
          </button>
          <button onClick={toggleRotationAxes} style={controlStyle(showRotationAxes)}>
            Flight Debug: {showRotationAxes ? 'On' : 'Off'}
          </button>
          <button onClick={toggleAttitudeDiagnostics} style={controlStyle(showAttitudeDiagnostics)}>
            Attitude Diag: {showAttitudeDiagnostics ? 'On' : 'Off'}
          </button>
          <button onClick={togglePerfLogging} style={controlStyle(perfLogging)}>
            Perf Log: {perfLogging ? 'On' : 'Off'}
          </button>
          <button onClick={cycleResolution} style={controlStyle(false)}>
            Max Resolution: {resolutionCap}x
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * High-frequency flight readouts (navball, telemetry, maneuver, attitude diag)
 * on their own ~30Hz render cadence. Reads sim state via getState() instead of
 * subscribing, so per-tick worker writes don't re-render the HUD — the same
 * decoupling the 3D scene gets from useFrame.
 */
function FlightReadouts() {
  countRender('FlightReadouts')
  useThrottledRender(30)

  const traj = useTrajectoriesStore.getState()
  const simTime = traj.getSimTime()
  const { curves, bodies, vehicles, vehicleControls } = traj
  const firstVehicle = Object.values(vehicles)[0]
  if (!firstVehicle) return null

  const vehicleControl = vehicleControls[firstVehicle.id]
  const throttle = vehicleControl?.throttle ?? 0
  const vehicleCurve = curves[firstVehicle.id]
  const parent = bodies[firstVehicle.parentId]
  const parentCurve = curves[firstVehicle.parentId]
  const maneuverNodes = useManeuverStore.getState().nodes
  const node = maneuverNodes[firstVehicle.id]
  const deliveredDeltaV = useManeuverStore.getState().delivered[firstVehicle.id] ?? 0
  const activeAutopilotMode = useAutopilotStore.getState().modes[firstVehicle.id] ?? 'off'
  const showAttitudeDiagnostics = useModeStore.getState().showAttitudeDiagnostics
  const showFlightDebug = useModeStore.getState().showRotationAxes

  const vehiclePosition = vehicleCurve ? evaluateCurve(vehicleCurve, simTime) : null
  const parentPosition = parentCurve ? evaluateCurve(parentCurve, simTime) : null
  const relativePosition = vehiclePosition && parentPosition
    ? [
        vehiclePosition[0] - parentPosition[0],
        vehiclePosition[1] - parentPosition[1],
        vehiclePosition[2] - parentPosition[2],
      ] as [number, number, number]
    : null
  const flightReadout = parent && vehicleCurve && parentCurve
    ? (() => {
        const vPos = vehiclePosition ?? evaluateCurve(vehicleCurve, simTime)
        const vVel = evaluateCurveVelocity(vehicleCurve, simTime)
        const pPos = parentPosition ?? evaluateCurve(parentCurve, simTime)
        const pVel = evaluateCurveVelocity(parentCurve, simTime)
        const relVel = [vVel[0] - pVel[0], vVel[1] - pVel[1], vVel[2] - pVel[2]] as [number, number, number]
        const parentRotationAxis = rotationAxisFromAxialTilt(parent.axialTilt)
        const frame = computeFlightReferenceFrame({
          relativePosition: [vPos[0] - pPos[0], vPos[1] - pPos[1], vPos[2] - pPos[2]],
          relativeVelocity: relVel,
          parentRadius: parent.radius,
          parentGm: parent.gm,
          parentAngularVelocity: parent.angularVelocity,
          parentRotationAxis,
          surfaceState: vehicleControl?.surfaceState ?? 'flying',
        })
        return {
          readout: computeFlightReadout({
            vehiclePosition: vPos,
            vehicleVelocity: vVel,
            parentPosition: pPos,
            parentVelocity: pVel,
            parentRadius: parent.radius,
            referenceVelocity: frame.navVelocity,
          }),
          frame,
          parentRotationAxis,
        }
      })()
    : null

  return (
    <>
      {vehicleControl && <ResourcesPanel control={vehicleControl} />}
      {vehicleControl && <StagingPanel control={vehicleControl} />}
      {showAttitudeDiagnostics && vehicleControl && (
        <AttitudeDiagnosticsPanel control={vehicleControl} />
      )}
      {showFlightDebug && vehicleControl && <FlightDebugPanel control={vehicleControl} />}
      {node && (
        <ManeuverNodePanel
          vesselId={firstVehicle.id}
          node={node}
          simTime={simTime}
          delivered={deliveredDeltaV}
          control={vehicleControl}
        />
      )}
      {vehicleControl && relativePosition && flightReadout && (
        <NavballCluster
          orientation={vehicleControl.orientation}
          relativePosition={relativePosition}
          relativeVelocity={flightReadout.frame.navVelocity}
          orbitNormal={flightReadout.frame.orbitNormal}
          parentRotationAxis={flightReadout.parentRotationAxis}
          onSelectMode={(mode) => useAutopilotStore.getState().toggleMode(firstVehicle.id, mode)}
          hasManeuverNode={!!node}
          mode={flightReadout.frame.mode}
          orbit={flightReadout.frame.orbit}
          throttle={throttle}
          forceRatio={computeForceLoadRatio({
            currentThrust: vehicleControl.currentThrust,
            aeroForceWorld: vehicleControl.aeroForceWorld,
            mass: vehicleControl.mass,
          })}
          atmosphereRatio={vehicleControl.pressureRatio ?? 0}
          maneuverRatio={node ? Math.min(1, Math.max(0, deliveredDeltaV / (nodeDeltaV(node) || 1))) : 0}
          surfaceState={vehicleControl.surfaceState}
          autopilotMode={activeAutopilotMode}
          maneuverDirection={node ? maneuverBurnDirection(node) ?? undefined : undefined}
          rows={flightTelemetryRows({
            readout: flightReadout.readout,
            throttle,
            angularVelocity: vehicleControl.angularVelocity,
            surfaceState: vehicleControl.surfaceState,
            autopilotMode: activeAutopilotMode,
            mass: vehicleControl.mass,
            maxThrust: vehicleControl.currentThrust ?? vehicleControl.maxThrust,
          })}
        />
      )}
    </>
  )
}

function AttitudeDiagnosticsPanel({ control }: { control: VehicleControlMeta }) {
  const rows = attitudeDiagnostics(control)
  if (!rows) return null
  return (
    <div
      style={{
        position: 'absolute',
        left: 16,
        bottom: 16,
        width: 220,
        padding: 12,
        background: 'rgba(0,0,0,0.6)',
        border: '1px solid rgba(120,200,255,0.4)',
        borderRadius: 4,
        color: 'white',
        fontFamily: 'monospace',
        fontSize: 12,
        pointerEvents: 'none',
      }}
    >
      <div style={{ color: '#78c8ff', fontWeight: 'bold', marginBottom: 8 }}>ATTITUDE CONTROL</div>
      {rows.map((row) => (
        <AttitudeAxisRow key={row.label} row={row} />
      ))}
      <div style={{ marginTop: 6, opacity: 0.5, fontSize: 10 }}>
        bar = commanded / max torque &nbsp; ω in °/s
      </div>
    </div>
  )
}

function AttitudeAxisRow({ row }: { row: AttitudeAxisDiagnostic }) {
  // Bar turns amber→red as the wheel approaches saturation.
  const hue = 140 - row.saturation * 140
  const rateDegPerSec = (row.angularRate * 180) / Math.PI
  return (
    <div style={{ marginBottom: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
        <span>{row.label}</span>
        <span style={{ opacity: 0.7 }}>
          {(row.saturation * 100).toFixed(0)}% &nbsp; {rateDegPerSec >= 0 ? '+' : ''}
          {rateDegPerSec.toFixed(1)}°/s
        </span>
      </div>
      <div style={{ height: 6, background: 'rgba(255,255,255,0.12)', borderRadius: 3, overflow: 'hidden' }}>
        <div
          style={{
            width: `${row.saturation * 100}%`,
            height: '100%',
            background: `hsl(${hue}, 80%, 55%)`,
          }}
        />
      </div>
    </div>
  )
}

/**
 * Always-on resources readout: total mass, remaining propellant, the ΔV that
 * propellant can still deliver, and live consumption (flow + time to depletion
 * while burning). Mirrors the old MASS card but as a standalone floating panel.
 */
function availableDeltaV({ mass, fuelMass, isp, stages }: VehicleControlMeta): number | null {
  // Per-stage ΔV when the craft is multi-part; otherwise the single-body budget.
  if (stages?.length) return stages.reduce((sum, s) => sum + s.deltaV, 0)
  if (mass === undefined || fuelMass === undefined || !isp) return null
  return deltaVBudget(mass, mass - fuelMass, isp)
}

function nodeDeltaV({ deltaV }: ManeuverNode): number {
  return Math.hypot(deltaV.prograde, deltaV.normal, deltaV.radial)
}

function ResourcesPanel({ control }: { control: VehicleControlMeta }) {
  const { mass, fuelMass, isp, currentThrust } = control
  if (mass === undefined || fuelMass === undefined) return null
  const flow = isp && currentThrust ? currentThrust / exhaustVelocity(isp) : 0
  const totalDv = availableDeltaV(control) ?? 0
  const burnLeft = flow > 0 ? fuelMass / flow : null
  const rows: { label: string; value: string; warn?: boolean }[] = [
    { label: 'MASS', value: `${thousands(mass)} kg` },
    { label: 'FUEL', value: `${thousands(fuelMass)} kg`, warn: fuelMass <= 0 },
    { label: 'ΔV', value: `${thousands(totalDv)} m/s` },
    { label: 'FLOW', value: `${thousands(flow, 1)} kg/s` },
  ]
  if (burnLeft !== null) rows.push({ label: 'BURN', value: formatBurnDuration(burnLeft) })

  return (
    <div
      style={{
        // `fixed` so it anchors to the viewport, not the short top HUD strip
        // (which is only as tall as its content — `absolute` here floated up and
        // ran off the top of the screen). Hugs the top-right corner; that region
        // is clear (the status readouts are all top-left).
        position: 'fixed',
        right: 16,
        top: 16,
        width: 170,
        maxHeight: 'calc(100vh - 220px)',
        overflowY: 'auto',
        padding: 12,
        background: 'rgba(0,0,0,0.6)',
        border: '1px solid rgba(210,225,255,0.3)',
        borderRadius: 4,
        color: 'white',
        fontFamily: 'monospace',
        fontSize: 12,
        pointerEvents: 'none',
      }}
    >
      <div style={{ color: '#9cd8ff', fontWeight: 'bold', marginBottom: 8 }}>RESOURCES</div>
      {rows.map((row) => (
        <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
          <span style={{ opacity: 0.7 }}>{row.label}</span>
          <span style={{ color: row.warn ? '#ff7777' : '#ffcd70' }}>{row.value}</span>
        </div>
      ))}
    </div>
  )
}

/** Per-stage ΔV breakdown + the STAGE control, pinned to the bottom-right. */
function StagingPanel({ control }: { control: VehicleControlMeta }) {
  const { stages, currentStage, canStage } = control
  if (!stages || stages.length === 0) return null
  return (
    <div
      style={{
        position: 'fixed',
        right: 16,
        bottom: 16,
        width: 170,
        padding: 12,
        background: 'rgba(0,0,0,0.6)',
        border: '1px solid rgba(210,225,255,0.3)',
        borderRadius: 4,
        color: 'white',
        fontFamily: 'monospace',
        fontSize: 12,
        pointerEvents: 'none',
      }}
    >
      <div style={{ color: '#9cd8ff', fontWeight: 'bold', marginBottom: 8 }}>STAGING</div>
      {stages.map((s) => (
        <div
          key={s.stage}
          style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2, opacity: s.stage === currentStage ? 1 : 0.55 }}
        >
          <span style={{ color: s.stage === currentStage ? '#9cd8ff' : 'inherit' }}>
            {s.stage === currentStage ? '▶ ' : '  '}S{s.stage}
          </span>
          <span style={{ color: '#ffcd70' }}>{thousands(s.deltaV)} m/s</span>
        </div>
      ))}
      <StageButton enabled={!!canStage} />
    </div>
  )
}

/**
 * Live physics telemetry to corroborate the unit tests — thrust/Isp/pressure for
 * the atmospheric model, torque + angular rate for gimbal vectoring, drag, and
 * the CoM. Pairs with the 3D FlightDebugOverlay; both gated by the Flight Debug
 * toggle. Left side, above the navball.
 */
function FlightDebugPanel({ control }: { control: VehicleControlMeta }) {
  const mag = (v?: [number, number, number]): number => (v ? Math.hypot(v[0], v[1], v[2]) : 0)
  const com = control.centerOfMass
  const rows: { label: string; value: string }[] = [
    { label: 'THROTTLE', value: `${Math.round(control.throttle * 100)}%` },
    { label: 'THRUST', value: `${thousands(mag(control.thrustBody))} N` },
    { label: 'ISP', value: control.isp !== undefined ? `${thousands(control.isp)} s` : '—' },
    { label: 'PRESS', value: control.pressureRatio !== undefined ? `${(control.pressureRatio * 100).toFixed(1)}%` : '—' },
    { label: 'TORQUE', value: `${thousands(mag(control.torqueBody))} N·m` },
    { label: 'ω', value: `${(mag(control.angularVelocity) * 180 / Math.PI).toFixed(2)} °/s` },
    { label: 'DRAG', value: `${thousands(mag(control.aeroForceWorld))} N` },
    { label: 'CoM', value: com ? `${com[2].toFixed(2)} m` : '—' },
    { label: 'STAGE', value: `${control.currentStage ?? 0}` },
  ]
  return (
    <div
      style={{
        position: 'fixed',
        left: 16,
        bottom: 224, // clear of the navball
        width: 190,
        padding: 12,
        background: 'rgba(0,0,0,0.6)',
        border: '1px solid rgba(255,138,24,0.4)',
        borderRadius: 4,
        color: 'white',
        fontFamily: 'monospace',
        fontSize: 12,
        pointerEvents: 'none',
      }}
    >
      <div style={{ color: '#ff8a18', fontWeight: 'bold', marginBottom: 8 }}>FLIGHT DEBUG</div>
      {rows.map((row) => (
        <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
          <span style={{ opacity: 0.7 }}>{row.label}</span>
          <span style={{ color: '#ffcd70' }}>{row.value}</span>
        </div>
      ))}
    </div>
  )
}

function StageButton({ enabled }: { enabled: boolean }) {
  return (
    <button
      onClick={() => {
        if (!enabled) return
        useInputStore.getState().push({ type: 'stage', simTime: useTrajectoriesStore.getState().getSimTime() })
      }}
      disabled={!enabled}
      style={{
        marginTop: 8,
        width: '100%',
        padding: '6px 0',
        background: enabled ? 'rgba(156,216,255,0.18)' : 'rgba(255,255,255,0.05)',
        border: `1px solid ${enabled ? 'rgba(156,216,255,0.5)' : 'rgba(255,255,255,0.15)'}`,
        borderRadius: 4,
        color: enabled ? 'white' : 'rgba(255,255,255,0.35)',
        fontFamily: 'monospace',
        fontSize: 11,
        letterSpacing: 1,
        cursor: enabled ? 'pointer' : 'default',
        pointerEvents: 'auto',
      }}
    >
      STAGE ⎵
    </button>
  )
}

interface ManeuverNodePanelProps {
  vesselId: string
  node: ManeuverNode
  simTime: number
  /** m/s already burned toward this node. */
  delivered: number
  control?: VehicleControlMeta
}

const ENCOUNTER_HORIZON_SECONDS = 30 * 86400
/** Real-time margin before the burn for the craft to swing onto its heading. */
const BURN_LEAD_SECONDS = 30

/**
 * Closest pass to a moon (or planet) of the current reference body if the node
 * is flown as planned. Bodies are read at call time, so call once per node edit.
 */
function plannedEncounter(node: ManeuverNode): Encounter | null {
  const { bodies, curves, vehicles, vehicleControls, getSimTime } = useTrajectoriesStore.getState()
  const parentId = vehicles[node.vesselId]?.parentId
  const now = getSimTime()
  const anomaly = anomalyAtTime(node.referenceElements, node.referenceSimTime, node.simTime)
  if (!parentId || anomaly === null) return null
  const atNode = stateAtAnomaly(node.referenceElements, anomaly)
  const velocity = applyManeuverDeltaV(atNode, node.deltaV)
  const after = stateToElements(atNode.position, velocity, node.referenceElements.mu)
  // A long burn misses by thousands of km if treated as instant, so fly it: half on each side of the node.
  const { mass = 0, maxThrust = 0, isp = 0 } = vehicleControls[node.vesselId] ?? {}
  const direction = maneuverBurnDirection(node)
  const seconds = burnTimeForDeltaV(nodeDeltaV(node), maxThrust, isp, mass)
  const startTime = node.simTime - seconds / 2
  const startAnomaly = anomalyAtTime(node.referenceElements, node.referenceSimTime, startTime)
  const burning = direction !== null && startAnomaly !== null && Number.isFinite(seconds)
  const period = after.e < 1 ? 2 * Math.PI * Math.sqrt(after.a ** 3 / after.mu) : Infinity
  return closestApproach({
    bodies: Object.values(bodies).flatMap((body) => {
      const curve = curves[body.id]
      if (!curve) return []
      const position = evaluateCurve(curve, now)
      return [{ id: body.id, gm: body.gm, radius: body.radius, position, velocity: evaluateCurveVelocity(curve, now) }]
    }),
    parentId,
    targetIds: Object.values(bodies).filter((body) => body.parentId === parentId).map((body) => body.id),
    craft: burning ? stateAtAnomaly(node.referenceElements, startAnomaly) : { position: atNode.position, velocity },
    burn: burning ? { direction, seconds, thrust: maxThrust, massFlow: massFlowRate(maxThrust, isp, 1), mass } : undefined,
    coastSeconds: Math.max(0, (burning ? startTime : node.simTime) - now),
    // shortcut: looks 30 days ahead at most, raise it when flying between planets.
    horizonSeconds: Math.min(period, ENCOUNTER_HORIZON_SECONDS),
  })
}

function ManeuverNodePanel({ vesselId, node, simTime, delivered, control }: ManeuverNodePanelProps) {
  const updateDeltaV = useManeuverStore((s) => s.updateDeltaV)
  const clearNode = useManeuverStore((s) => s.clearNode)
  const dt = node.simTime - simTime
  const totalDeltaV = nodeDeltaV(node)
  const remainingDeltaV = Math.max(0, totalDeltaV - delivered)
  const { mass, maxThrust, isp } = control ?? {}
  const encounter = useMemo(() => plannedEncounter(node), [node])
  const encounterName = useTrajectoriesStore((s) => (encounter ? s.bodies[encounter.bodyId]?.name : undefined))
  // Burn time accounts for mass lost as propellant burns (Tsiolkovsky), not the
  // naive m·ΔV/F. ΔV budget is what the remaining fuel can actually deliver.
  const burnDuration =
    remainingDeltaV > 0 && mass && maxThrust && maxThrust > 0 && isp && isp > 0
      ? burnTimeForDeltaV(remainingDeltaV, maxThrust, isp, mass)
      : null
  const dvAvailable = control ? availableDeltaV(control) : null
  const insufficientFuel = dvAvailable !== null && remainingDeltaV > dvAvailable
  // Half the burn on each side of the node.
  const burnStart = node.simTime - (burnDuration !== null && Number.isFinite(burnDuration) ? burnDuration / 2 : 0)
  const warpTo = burnStart - BURN_LEAD_SECONDS

  // Use refs so the hold-to-repeat callbacks always see the latest deltaV
  // instead of capturing stale values from when the button was first pressed.
  const deltaVRef = useRef(node.deltaV)
  useEffect(() => {
    deltaVRef.current = node.deltaV
  })
  const adjust = (key: keyof ManeuverDeltaV, delta: number) => {
    updateDeltaV(vesselId, { [key]: deltaVRef.current[key] + delta })
  }

  return (
    <div
      style={{
        position: 'absolute',
        right: 16,
        top: 160,
        width: 370,
        padding: 12,
        background: 'rgba(0,0,0,0.6)',
        border: '1px solid rgba(255,204,0,0.4)',
        borderRadius: 4,
        color: 'white',
        fontFamily: 'monospace',
        fontSize: 12,
        pointerEvents: 'auto',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
        <div style={{ color: '#ffcc00', fontWeight: 'bold' }}>MANEUVER NODE</div>
        <button
          onClick={() => clearNode(vesselId)}
          style={{
            background: 'transparent',
            color: '#ff7777',
            border: '1px solid #883333',
            borderRadius: 3,
            padding: '0 6px',
            cursor: 'pointer',
            fontFamily: 'monospace',
          }}
        >
          ×
        </button>
      </div>
      <div style={{ opacity: 0.7, fontSize: 11 }}>
        {dt >= 0 ? `T- ${formatTime(dt)}` : `passed ${formatTime(-dt)} ago`}
      </div>
      <div style={{ marginTop: 4, fontSize: 11 }}>
        Total ΔV: <span style={{ color: '#ffcc00' }}>{totalDeltaV.toFixed(1)} m/s</span>
      </div>
      <div style={{ marginTop: 2, fontSize: 11 }}>
        Remaining: <span style={{ color: '#ffcc00' }}>{remainingDeltaV.toFixed(1)} m/s</span>
      </div>
      {dvAvailable !== null && (
        <div style={{ marginTop: 2, fontSize: 11 }}>
          ΔV avail:{' '}
          <span style={{ color: insufficientFuel ? '#ff7777' : '#9cff8f' }}>
            {dvAvailable.toFixed(1)} m/s
          </span>
          {insufficientFuel && <span style={{ color: '#ff7777' }}> ⚠ not enough fuel</span>}
        </div>
      )}
      {burnDuration !== null && (
        <div style={{ marginTop: 2, fontSize: 11 }}>
          Burn time: <span style={{ color: '#ffcc00' }}>{formatBurnDuration(burnDuration)}</span>
          {burnStart > simTime && <> · start in {formatTime(burnStart - simTime)}</>}
        </div>
      )}
      {encounter && (
        <div style={{ marginTop: 2, fontSize: 11 }}>
          {encounterName}:{' '}
          <span style={{ color: '#ffcc00' }}>
            {encounter.altitude <= 0 ? 'impact' : `passes at ${thousands(encounter.altitude / 1000)} km`}
          </span>{' '}
          {formatTime(encounter.seconds)} after burn
        </div>
      )}
      <button
        type="button"
        disabled={warpTo <= simTime}
        onClick={() => useInputStore.getState().push({ type: 'warp-to', targetTime: warpTo, simTime })}
        style={{ ...deltaButtonStyle, marginTop: 8, width: '100%', padding: '4px 0', opacity: warpTo > simTime ? 1 : 0.4 }}
      >
        WARP TO BURN
      </button>
      <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {DELTA_V_AXES.map(({ key, positive, negative }) => (
          <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div style={{ width: 68, opacity: 0.7 }}>{positive}/{negative}</div>
            <HoldButton onAction={() => adjust(key, -100)}>−100</HoldButton>
            <HoldButton onAction={() => adjust(key, -10)}>−10</HoldButton>
            <HoldButton onAction={() => adjust(key, -1)}>−1</HoldButton>
            <div style={{ flex: 1, textAlign: 'center', color: node.deltaV[key] !== 0 ? '#ffcc00' : '#ccc' }}>
              {node.deltaV[key].toFixed(1)}
            </div>
            <HoldButton onAction={() => adjust(key, 1)}>+1</HoldButton>
            <HoldButton onAction={() => adjust(key, 10)}>+10</HoldButton>
            <HoldButton onAction={() => adjust(key, 100)}>+100</HoldButton>
          </div>
        ))}
      </div>
    </div>
  )
}

function formatBurnDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return '∞'
  if (seconds < 60) return `${seconds.toFixed(1)} s`
  return formatTime(seconds)
}

const HOLD_DELAY_MS = 250
const HOLD_INTERVAL_MS = 60

function HoldButton({ onAction, children }: { onAction: () => void; children: ReactNode }) {
  // Repeat onAction while the pointer is held: one immediate call, then
  // accelerating repeats after an initial delay.
  const actionRef = useRef(onAction)
  useEffect(() => {
    actionRef.current = onAction
  })
  const delayTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const intervalTimer = useRef<ReturnType<typeof setInterval> | null>(null)

  const stop = () => {
    if (delayTimer.current !== null) {
      clearTimeout(delayTimer.current)
      delayTimer.current = null
    }
    if (intervalTimer.current !== null) {
      clearInterval(intervalTimer.current)
      intervalTimer.current = null
    }
  }

  const start = () => {
    stop()
    actionRef.current()
    delayTimer.current = setTimeout(() => {
      intervalTimer.current = setInterval(() => actionRef.current(), HOLD_INTERVAL_MS)
    }, HOLD_DELAY_MS)
  }

  useEffect(() => stop, [])

  return (
    <button
      onPointerDown={(event) => {
        event.preventDefault()
        ;(event.target as HTMLButtonElement).setPointerCapture(event.pointerId)
        start()
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onBlur={stop}
      style={deltaButtonStyle}
    >
      {children}
    </button>
  )
}

const deltaButtonStyle: CSSProperties = {
  background: 'rgba(255,255,255,0.08)',
  color: 'white',
  border: '1px solid rgba(255,255,255,0.2)',
  borderRadius: 3,
  padding: '2px 4px',
  cursor: 'pointer',
  fontFamily: 'monospace',
  fontSize: 10,
  minWidth: 28,
}
