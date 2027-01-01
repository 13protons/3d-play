/**
 * Live flight-debug overlay for a multi-part craft. Rendered as a child of the
 * Vessel's group, so it inherits the orientation rotation and the vehicle render
 * layer; everything here is in the body frame, positioned relative to the center
 * of mass. The thrust/drag rays are scaled by magnitude (shared scale, so thrust vs drag is
 * directly comparable); torque has its own scale. Lengths are capped so an
 * extreme value can't shoot off to infinity. Exact magnitudes live in the panel.
 *
 * It subscribes to the high-frequency control telemetry on its own throttled
 * cadence so refreshing the vectors doesn't re-render the whole Vessel tree.
 */

import { DebugMarker } from './DebugMarker'
import { WebGPULine } from './WebGPULine'
import { useTrajectoriesStore } from '../state/trajectories'
import { useThrottledRender } from '../ui/useThrottledRender'
import { type Mat3, type Quaternion, type Vec3, mat3FromQuaternion, mat3MulVec, mat3Transpose } from '../sim/vehicle/mat3'

/** Where an engine pushes + nominal thrust axis (body frame) and its staging group. */
export interface DebugEngine {
  position: Vec3
  direction: Vec3
  stage: number
}

interface FlightDebugOverlayProps {
  vehicleId: string
  engines: DebugEngine[]
}

const COLORS = {
  com: '#ffffff',
  cop: '#ff4df8',
  axisX: '#ff6b6b',
  axisY: '#7dff7a',
  axisZ: '#5ecbff',
  engine: '#ffcd70',
  thrust: '#ff8a18',
  torque: '#c08bff',
  drag: '#ff4df8',
}

const AXIS_LEN = 40
/** Newtons per metre (shared by thrust + drag so their lengths compare). */
const FORCE_PER_UNIT = 26_000
/** N·m per metre for the torque ray. */
const TORQUE_PER_UNIT = 22_500
/** Cap on any ray's length (metres) so an extreme value stays on-screen-ish. */
const MAX_RAY_LEN = 270

function norm(v: Vec3): Vec3 | null {
  const m = Math.hypot(v[0], v[1], v[2])
  if (!(m > 0) || !Number.isFinite(m)) return null
  return [v[0] / m, v[1] / m, v[2] / m]
}

/** Rotate a world-frame vector into the body frame (Rᵀ·w). */
function worldToBody(world: Vec3, orientation: Quaternion): Vec3 {
  const rt: Mat3 = mat3Transpose(mat3FromQuaternion(orientation))
  return mat3MulVec(rt, world)
}

export function FlightDebugOverlay({ vehicleId, engines }: FlightDebugOverlayProps) {
  useThrottledRender(15)
  const controls = useTrajectoriesStore.getState().vehicleControls[vehicleId]
  if (!controls) return null

  const com = controls.centerOfMass ?? [0, 0, 0]
  const stage = controls.currentStage ?? 0
  const dragBody = controls.aeroForceWorld ? worldToBody(controls.aeroForceWorld, controls.orientation) : undefined

  // Body point relative to the CoM (which sits at the origin).
  const at = (p: Vec3): [number, number, number] => [
    p[0] - com[0],
    p[1] - com[1],
    p[2] - com[2],
  ]
  const origin: [number, number, number] = [0, 0, 0]
  // Fixed-length direction indicator (used for the engines' nominal axes).
  const dirRay = (v: Vec3 | undefined, length: number): [number, number, number][] | null => {
    if (!v) return null
    const u = norm(v)
    return u ? [origin, [u[0] * length, u[1] * length, u[2] * length]] : null
  }
  // Magnitude-scaled ray: length = |v| / perUnit, capped. Tiny force → tiny ray,
  // none → nothing, so the lengths read as actual relative magnitudes.
  const scaledRay = (v: Vec3 | undefined, perUnit: number, from = origin): [number, number, number][] | null => {
    if (!v) return null
    const m = Math.hypot(v[0], v[1], v[2])
    const u = norm(v)
    if (!u || !(m > 0)) return null
    const len = Math.min(m / perUnit, MAX_RAY_LEN)
    return [from, [from[0] + u[0] * len, from[1] + u[1] * len, from[2] + u[2] * len]]
  }

  // Each force starts where it pushes: thrust amid the firing engines, air at its center of pressure.
  const firing = engines.filter((e) => e.stage === stage).map((e) => at(e.position))
  const thrustFrom = firing.length ? ([0, 1, 2].map((k) => firing.reduce((sum, p) => sum + p[k], 0) / firing.length) as Vec3) : origin
  const thrustRay = scaledRay(controls.thrustBody, FORCE_PER_UNIT, thrustFrom)
  const torqueRay = scaledRay(controls.torqueBody, TORQUE_PER_UNIT)
  const dragRay = scaledRay(dragBody, FORCE_PER_UNIT, controls.centerOfPressure && at(controls.centerOfPressure))

  return (
    <group>
      <DebugMarker position={origin} label="CoM mass" color={COLORS.com} />
      {/* Center of pressure: drag acts here; its offset from the CoM (origin) is
          the stability arm — behind the CoM weathervanes, ahead tumbles. */}
      {controls.centerOfPressure && (
        <DebugMarker position={at(controls.centerOfPressure)} label="CoP air" color={COLORS.cop} side="left" />
      )}
      <WebGPULine points={[[-AXIS_LEN, 0, 0], [AXIS_LEN, 0, 0]]} color={COLORS.axisX} lineWidth={1.5} depthTest={false} depthWrite />
      <WebGPULine points={[[0, -AXIS_LEN, 0], [0, AXIS_LEN, 0]]} color={COLORS.axisY} lineWidth={1.5} depthTest={false} depthWrite />
      <WebGPULine points={[[0, 0, -AXIS_LEN], [0, 0, AXIS_LEN]]} color={COLORS.axisZ} lineWidth={1.5} depthTest={false} depthWrite />

      {engines.map((e, i) => {
        const dir = dirRay(e.direction, 20)
        return (
          <group key={i} position={at(e.position)}>
            <DebugMarker position={origin} label={`Engine S${e.stage}`} color={COLORS.engine} opacity={e.stage === stage ? 1 : 0.5} />
            {dir && <WebGPULine points={dir} color={COLORS.engine} lineWidth={1} depthTest={false} depthWrite />}
          </group>
        )
      })}

      {thrustRay && <WebGPULine points={thrustRay} color={COLORS.thrust} lineWidth={3} depthTest={false} depthWrite />}
      {torqueRay && <WebGPULine points={torqueRay} color={COLORS.torque} lineWidth={3} depthTest={false} depthWrite />}
      {dragRay && <WebGPULine points={dragRay} color={COLORS.drag} lineWidth={3} depthTest={false} depthWrite />}
    </group>
  )
}
