import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useTrajectoriesStore } from '../state/trajectories'
import { useCameraStore } from '../state/camera'
import { useFlybyStore } from '../state/flyby'
import { useManeuverStore } from '../state/maneuver'
import { useGraphicsStore } from '../state/graphics'
import { useSoundStore } from '../state/sound'
import { useModeStore } from '../state/mode'
import { useAutopilotStore } from '../state/autopilot'
import { useInputStore } from '../state/input'
import {
  maneuverBurnDirection,
  type ManeuverDeltaV,
  type ManeuverNode,
} from '../sim/maneuverNode'
import { BURN_LEAD_SECONDS, coastingEncounter, planCapture, planTransfer, plannedEncounter, transferTarget } from '../state/transferPlan'
import { attitudeDiagnostics, type AttitudeAxisDiagnostic } from './attitudeDiagnostics'
import { countRender } from '../render/perfCounters'
import { useThrottledRender } from './useThrottledRender'
import { TooltipOverlay } from './Tooltip'
import { TouchKey } from './TouchControls'
import { useTouch } from './useTouch'
import { COLORS } from '../render/flightDebugColors'
import type { VehicleControlMeta } from '../state/trajectories'
import { groundHeightBelow } from '../state/flightMoment'
import { evaluateCurve, evaluateCurveVelocity } from '../sim/curves'
import { computeFlightReadout, flightTelemetryRows } from './flightReadout'
import { burnTimeForDeltaV, deltaVBudget, exhaustVelocity } from '../sim/vehicle/thrust'
import { ClockTrouble } from './ClockTrouble'
import { playInterface } from './interfaceSounds'
import { ManeuverPanel } from './ManeuverPanel'
import { NavballCluster } from './Navball'
import { computeForceLoadRatio } from './navballInstrumentMath'
import {
  computeFlightReferenceFrame,
  rotationAxisFromAxialTilt,
} from '../sim/vehicle/referenceFrame'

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
  const waitingForTerrain = useTrajectoriesStore((s) => s.waitingForTerrain)
  const bodies = useTrajectoriesStore((s) => s.bodies)
  const vehicles = useTrajectoriesStore((s) => s.vehicles)
  const followTargetId = useCameraStore((s) => s.followTargetId)
  const activeView = useModeStore((s) => s.activeView)
  const showKeyboardShortcuts = useModeStore((s) => s.showKeyboardShortcuts)
  const touch = useTouch()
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
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: touch ? '8px 16px' : '8px 32px' }}>
        <div>
          <div style={{ opacity: 0.6, fontSize: 11 }}>SIM TIME</div>
          <SimClock />
        </div>
        <div>
          <div style={{ opacity: 0.6, fontSize: 11 }}>WARP</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {touch && <TouchKey press="[" label="Slower time" style={warpKeyStyle}>−</TouchKey>}
            {warpRate}x
            {touch && <TouchKey press="]" label="Faster time" style={warpKeyStyle}>+</TouchKey>}
          </div>
          {(waitingForTerrain || warpLimited) && (
            <div style={{ opacity: 0.6, fontSize: 11 }}>{waitingForTerrain ? 'LOADING TERRAIN' : 'max this close'}</div>
          )}
          <ClockTrouble />
        </div>
        {!touch && (
          <>
            <div>
              <div style={{ opacity: 0.6, fontSize: 11 }}>FOLLOWING</div>
              <div>{targetName}</div>
            </div>
            <div>
              <div style={{ opacity: 0.6, fontSize: 11 }}>VIEW</div>
              <div>{activeView.toUpperCase()}</div>
            </div>
          </>
        )}
        <CoastingPass />
      </div>

      <div style={{ marginTop: 12 }}>
        <DebugMenu />
        <VolumeButton of="effects" label="SFX" />
        <VolumeButton of="music" label="Music" />
        {touch && (
          <>
            <TouchKey press="m" label="Map" style={menuKeyStyle}>{activeView === 'orbital' ? 'Ship' : 'Map'}</TouchKey>
            <TouchKey press="Escape" label="Menu" style={menuKeyStyle}>Menu</TouchKey>
          </>
        )}
      </div>

      {showKeyboardShortcuts && (
        <div style={{ marginTop: 8, opacity: 0.5, fontSize: 11 }}>
          [ / ] warp &nbsp; Z/X throttle &nbsp; Ctrl+Z full &nbsp; Ctrl+X cut &nbsp; T SAS &nbsp; M map
          &nbsp; WASD/QE reaction wheel
          &nbsp; scroll to zoom &nbsp; drag to orbit &nbsp; esc menu &nbsp; ? hide
        </div>
      )}
      <FlightReadouts />
      {/* A finger never leaves a button, so its label would stay. */}
      {!touch && <TooltipOverlay />}
    </div>
  )
}

/** What a flyby means and what to do about it, for someone who has never entered orbit. */
function flybyAdvice({ name, impact, arrived, leaving }: { name: string; impact: boolean; arrived: boolean; leaving: boolean }): string {
  if (impact) return `You are on course to hit the ${name}. To miss it, burn sideways to your path; the earlier, the less fuel it takes.`
  if (leaving) return `You are past the closest point and heading away. Burn retrograde now to stay.`
  if (arrived) return `The ${name} will bend your path, then you will fly away again. To stay, slow down at the closest point (PE).`
  return `You will meet the ${name} (MEET), and its gravity will swing you onto the blue path. Once you are close, you can plan a burn to stay there instead.`
}

/** Where the craft ends up if it just keeps coasting, so a course can be checked and corrected on the way. */
function CoastingPass() {
  const vesselId = useTrajectoriesStore((s) => s.playerVehicleId)
  const encounter = useFlybyStore((s) => s.coasting)
  const name = useTrajectoriesStore((s) => (encounter ? s.bodies[encounter.bodyId]?.name : undefined))
  const arrived = useTrajectoriesStore((s) => encounter?.bodyId === s.vehicles[vesselId]?.parentId)
  useEffect(() => {
    if (!vesselId) return
    const timer = setInterval(() => useFlybyStore.setState({ coasting: coastingEncounter(vesselId) }), 1000)
    return () => {
      clearInterval(timer)
      useFlybyStore.setState({ coasting: null })
    }
  }, [vesselId])
  if (!vesselId || !encounter || !name) return null
  const { altitude, seconds, flyby } = encounter
  const leaving = arrived && seconds === 0
  const advice = flyby && flybyAdvice({ name, impact: altitude <= 0, arrived, leaving })
  return (
    <>
      <div>
        <div style={{ opacity: 0.6, fontSize: 11 }}>{leaving ? `LEAVING ${name.toUpperCase()}` : `${name.toUpperCase()} PASS`}</div>
        <div style={{ color: altitude <= 0 ? '#ff7777' : '#ffcc00' }}>
          {altitude <= 0 ? 'impact' : `${thousands(altitude / 1000)} km`}
        </div>
        <div style={{ opacity: 0.6, fontSize: 11 }}>in {formatTime(leaving ? flyby?.exitSeconds ?? 0 : seconds)}</div>
      </div>
      {/* Under the readouts: a full row, clear of the mission banner in the middle. */}
      {advice && <div style={{ flexBasis: '100%' }}><div style={{ maxWidth: 420, fontSize: 12, lineHeight: 1.4 }}>{advice}</div></div>}
    </>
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

const warpKeyStyle: CSSProperties = { width: 36, height: 32 }
const menuKeyStyle: CSSProperties = { ...controlBaseStyle, display: 'inline-block', marginLeft: 6, background: '#1a1a2e', borderRadius: 0 }

/** Shared style for the debug-menu items; `active` highlights toggles that are on. */
function controlStyle(active: boolean): CSSProperties {
  return { ...controlBaseStyle, background: active ? 'rgba(255,255,255,0.25)' : '#1a1a2e' }
}

function VolumeButton({ of, label }: { of: 'effects' | 'music'; label: string }) {
  const volume = useSoundStore((s) => s[of])
  const cycle = useSoundStore((s) => s.cycle)
  return (
    <button data-sound="none" onClick={() => {
      cycle(of)
      // Afterwards, to be heard at the new volume.
      playInterface('press')
    }} style={{ ...controlStyle(false), marginLeft: 6, pointerEvents: 'auto' }}>
      {label}: {volume === 0 ? 'Off' : `${volume * 100}%`}
    </button>
  )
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
  const resolution = useGraphicsStore((s) => s.resolution)
  const cycleResolution = useGraphicsStore((s) => s.cycleResolution)

  return (
    <div style={{ position: 'relative', display: 'inline-block', pointerEvents: 'auto' }}>
      <button aria-expanded={open} onClick={() => setOpen((v) => !v)} style={controlStyle(open)}>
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
          <button aria-pressed={showRotationAxes} onClick={toggleRotationAxes} style={controlStyle(showRotationAxes)}>
            Flight Debug: {showRotationAxes ? 'On' : 'Off'}
          </button>
          <button aria-pressed={showAttitudeDiagnostics} onClick={toggleAttitudeDiagnostics} style={controlStyle(showAttitudeDiagnostics)}>
            Attitude Diag: {showAttitudeDiagnostics ? 'On' : 'Off'}
          </button>
          <button aria-pressed={perfLogging} onClick={togglePerfLogging} style={controlStyle(perfLogging)}>
            Perf Log: {perfLogging ? 'On' : 'Off'}
          </button>
          <button onClick={cycleResolution} style={controlStyle(false)}>
            Resolution: {resolution ? `${resolution}p` : 'Native'}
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
  const { curves, bodies, vehicles, playerVehicleId, vehicleControls } = traj
  const playerVehicle = vehicles[playerVehicleId]
  if (!playerVehicle) return null

  const vehicleControl = vehicleControls[playerVehicle.id]
  const throttle = vehicleControl?.throttle ?? 0
  const vehicleCurve = curves[playerVehicle.id]
  const parent = bodies[playerVehicle.parentId]
  const parentCurve = curves[playerVehicle.parentId]
  const maneuverNodes = useManeuverStore.getState().nodes
  const node = maneuverNodes[playerVehicle.id]
  const deliveredDeltaV = useManeuverStore.getState().delivered[playerVehicle.id] ?? 0
  const activeAutopilotMode = useAutopilotStore.getState().modes[playerVehicle.id] ?? 'off'
  const showAttitudeDiagnostics = useModeStore.getState().showAttitudeDiagnostics
  const { coasting } = useFlybyStore.getState()
  const approach = coasting?.bodyId === playerVehicle.parentId && coasting.seconds > 0 ? coasting : null
  const showFlightDebug = useModeStore.getState().showRotationAxes
  // Read here: the compiler skips this component (its hook-like store reads follow an early return), but in
  // PlanButton it cached this on the vessel id, so the answer went stale.
  const target = transferTarget(playerVehicle.id)?.name ?? null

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
            groundHeight: parent.hasTerrain ? groundHeightBelow(parent, [vPos[0] - pPos[0], vPos[1] - pPos[1], vPos[2] - pPos[2]], simTime) : null,
            groundClearance: vehicleControl?.groundClearance,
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
          vesselId={playerVehicle.id}
          node={node}
          simTime={simTime}
          delivered={deliveredDeltaV}
          control={vehicleControl}
          target={target}
        />
      )}
      {!node && vehicleControl?.surfaceState === 'flying' && <PlanButton target={target} vesselId={playerVehicle.id} parentId={playerVehicle.parentId} />}
      {vehicleControl && relativePosition && flightReadout && (
        <NavballCluster
          orientation={vehicleControl.orientation}
          relativePosition={relativePosition}
          relativeVelocity={flightReadout.frame.navVelocity}
          orbitNormal={flightReadout.frame.orbitNormal}
          parentRotationAxis={flightReadout.parentRotationAxis}
          onSelectMode={(mode) => useAutopilotStore.getState().toggleMode(playerVehicle.id, mode)}
          hasManeuverNode={!!node}
          mode={flightReadout.frame.mode}
          // The flyby counts every body's pull, so far out its low point is hundreds of km closer to the truth.
          orbit={approach ? { ...flightReadout.frame.orbit, periapsisAltitude: approach.altitude } : flightReadout.frame.orbit}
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
  const touch = useTouch()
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
  // Only what a pilot decides by, where there is no room for more.
  const shown = touch ? rows.filter(({ label }) => label === 'FUEL' || label === 'ΔV') : rows

  return (
    <div
      style={{
        // `fixed` so it anchors to the viewport, not the short top HUD strip
        // (which is only as tall as its content — `absolute` here floated up and
        // ran off the top of the screen). Hugs the top-right corner; that region
        // is clear (the status readouts are all top-left).
        position: 'fixed',
        right: touch ? 12 : 16,
        top: touch ? 12 : 16,
        width: touch ? 136 : 170,
        maxHeight: 'calc(100vh - 220px)',
        overflowY: 'auto',
        padding: touch ? 6 : 12,
        background: 'rgba(0,0,0,0.6)',
        border: '1px solid rgba(210,225,255,0.3)',
        borderRadius: 4,
        color: 'white',
        fontFamily: 'monospace',
        fontSize: 12,
        pointerEvents: 'none',
      }}
    >
      {!touch && <div style={{ color: '#9cd8ff', fontWeight: 'bold', marginBottom: 8 }}>RESOURCES</div>}
      {shown.map((row) => (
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
  const touch = useTouch()
  const { stages, currentStage, canStage } = control
  // By touch the stage button is with the other controls.
  if (touch || !stages || stages.length === 0) return null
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
  const cop = control.centerOfPressure
  const cot = control.centerOfThrust
  const rows: { label: string; value: string; color?: string }[] = [
    { label: 'THROTTLE', value: `${Math.round(control.throttle * 100)}%` },
    { label: 'THRUST', value: `${thousands(mag(control.thrustBody))} N`, color: COLORS.thrust },
    { label: 'ISP', value: control.isp !== undefined ? `${thousands(control.isp)} s` : '—' },
    { label: 'PRESS', value: control.pressureRatio !== undefined ? `${(control.pressureRatio * 100).toFixed(1)}%` : '—' },
    { label: 'TORQUE', value: `${thousands(mag(control.torqueBody))} N·m`, color: COLORS.torque },
    { label: 'ω', value: `${(mag(control.angularVelocity) * 180 / Math.PI).toFixed(2)} °/s` },
    { label: 'AIR FORCE', value: `${thousands(mag(control.aeroForceWorld))} N`, color: COLORS.air },
    { label: 'DYN PRESS', value: control.dynamicPressure !== undefined ? `${(control.dynamicPressure / 1000).toFixed(1)} kPa` : '—' },
    { label: 'MACH', value: control.mach !== undefined ? control.mach.toFixed(2) : '—' },
    { label: 'TO WIND', value: control.windAngle !== undefined ? `${(control.windAngle * 180 / Math.PI).toFixed(1)}°` : '—' },
    { label: 'AIR MODEL', value: control.airMeasured === undefined ? '—' : control.airMeasured ? 'measured' : 'simple' },
    { label: 'CoM', value: com ? `${com[2].toFixed(2)} m` : '—', color: COLORS.com },
    { label: 'CoP', value: cop ? `${cop[2].toFixed(2)} m` : '—', color: COLORS.air },
    { label: 'CoT', value: cot ? `${cot[2].toFixed(2)} m` : '—', color: COLORS.thrust },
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
          <span style={row.color ? { color: row.color } : { opacity: 0.7 }}>{row.label}</span>
          <span style={{ color: '#ffcd70' }}>{row.value}</span>
        </div>
      ))}
    </div>
  )
}

function StageButton({ enabled }: { enabled: boolean }) {
  return (
    <button
      data-sound="confirm"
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
  /** Moon the planner can aim for, if any. */
  target: string | null
}

/** Offers the next big step from here: leave for a moon, or stay at the one being passed. */
function PlanButton({ vesselId, parentId, target }: { vesselId: string; parentId: string; target: string | null }) {
  const flyby = useFlybyStore((s) => s.coasting)
  const parentName = useTrajectoriesStore((s) => s.bodies[parentId]?.name ?? '')
  const canStay = flyby?.flyby && flyby.bodyId === parentId && flyby.altitude > 0 && flyby.seconds > BURN_LEAD_SECONDS
  if (!target && !canStay) return null
  return (
    <button
      type="button"
      onClick={() => (canStay ? planCapture(vesselId, flyby) : planTransfer(vesselId))}
      style={{ ...deltaButtonStyle, position: 'absolute', right: 16, top: 160, padding: '6px 12px', fontSize: 12, pointerEvents: 'auto' }}
    >
      {canStay ? `PLAN ${parentName.toUpperCase()} ORBIT` : `PLAN ${target?.toUpperCase()} TRANSFER`}
    </button>
  )
}

function ManeuverNodePanel({ vesselId, node, simTime, delivered, control, target }: ManeuverNodePanelProps) {
  const encounter = useMemo(() => plannedEncounter(node), [node])
  useEffect(() => {
    useFlybyStore.setState({ planned: encounter })
    return () => useFlybyStore.setState({ planned: null })
  }, [encounter])
  const encounterName = useTrajectoriesStore((s) => (encounter ? s.bodies[encounter.bodyId]?.name : undefined))
  const { mass = 0, maxThrust = 0, isp = 0 } = control ?? {}
  const seconds = burnTimeForDeltaV(Math.max(0, nodeDeltaV(node) - delivered), maxThrust, isp, mass)
  const burnSeconds = Number.isFinite(seconds) ? seconds : null
  // Half the burn on each side of the node.
  const burnStart = node.simTime - (burnSeconds ?? 0) / 2
  const warpTo = burnStart - BURN_LEAD_SECONDS

  // Read from the store on every step: a held button repeats faster than this re-renders.
  const nudge = (step: number) => {
    const { nodes, moveNode } = useManeuverStore.getState()
    const time = (nodes[vesselId]?.simTime ?? 0) + step
    if (time > useTrajectoriesStore.getState().getSimTime()) moveNode(vesselId, time)
  }
  const adjust = (axis: keyof ManeuverDeltaV, delta: number) => {
    const { nodes, updateDeltaV } = useManeuverStore.getState()
    if (nodes[vesselId]) updateDeltaV(vesselId, { [axis]: nodes[vesselId].deltaV[axis] + delta })
  }

  return (
    <div style={{ position: 'absolute', right: 16, top: 160 }}>
      <ManeuverPanel
        key={node.referenceSimTime}
        burnStartsIn={burnStart - simTime}
        burnSeconds={burnSeconds}
        deltaV={node.deltaV}
        delivered={delivered}
        available={control ? availableDeltaV(control) : null}
        pass={encounter && encounterName ? { name: encounterName, altitude: encounter.altitude, seconds: encounter.seconds } : null}
        target={target}
        onWarp={warpTo > simTime ? () => useInputStore.getState().push({ type: 'warp-to', targetTime: warpTo, simTime }) : undefined}
        onFindWindow={() => planTransfer(vesselId)}
        onNudge={nudge}
        onAdjust={adjust}
        onClear={() => useManeuverStore.getState().clearNode(vesselId)}
      />
    </div>
  )
}

function formatBurnDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return '∞'
  if (seconds < 60) return `${seconds.toFixed(1)} s`
  return formatTime(seconds)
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
