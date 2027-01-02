import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Vector3 } from 'three'
import { useModeStore } from '../../state/mode'
import { useTrajectoriesStore } from '../../state/trajectories'
import { evaluateCurve } from '../../sim/curves'
import { MagnitudeStars } from './MagnitudeStars'
import {
  NAKED_EYE_LIMIT,
  SUN_ANGULAR_RADIUS,
  computeSunHorizon,
  createTwilightColumnSampler,
  limitingMagnitude,
} from './sunHorizon'

const STAR_SHELL_RADIUS = 5e8 // matches the vehicle view's previous star shell

const SCRATCH_SUN = new Vector3()

/**
 * The vehicle view's stars: magnitude-graded, fading in as the limiting magnitude rises through
 * twilight, and always full on airless bodies. The sky itself is ./atmosphere.ts.
 */
export function VehicleSky() {
  // Live limiting magnitude for the starfield, written each frame below and read by MagnitudeStars.
  const limitRef = useRef(NAKED_EYE_LIMIT)

  // Stable per-instance sampler: far-field skip + change-driven (time-warp-correct) throttle.
  const samplerRef = useRef(createTwilightColumnSampler())

  useFrame(() => {
    if (useModeStore.getState().activeView !== 'vehicle') return

    const store = useTrajectoriesStore.getState()
    const vehicle = store.vehicles[store.playerVehicleId]
    const parentBody = vehicle ? store.bodies[vehicle.parentId] : undefined
    const sun = Object.values(store.bodies).find((b) => b.emissive)
    if (!vehicle || !parentBody || !sun) return

    const atmo = parentBody.atmosphereRender
    if (!atmo) {
      limitRef.current = NAKED_EYE_LIMIT
      return
    }

    const { curves } = store
    const vehicleCurve = curves[vehicle.id]
    const parentCurve = curves[parentBody.id]
    const sunCurve = curves[sun.id]
    if (!vehicleCurve || !parentCurve || !sunCurve) return

    const t = store.getSimTime()
    const vp = evaluateCurve(vehicleCurve, t) as [number, number, number]
    const pp = evaluateCurve(parentCurve, t) as [number, number, number]
    const sp = evaluateCurve(sunCurve, t) as [number, number, number]

    // Directions are translation-invariant, so the floating-origin offset drops out.
    SCRATCH_SUN.set(sp[0] - vp[0], sp[1] - vp[1], sp[2] - vp[2]).normalize()
    const observer = { x: vp[0], y: vp[1], z: vp[2] }
    const planetCenter = { x: pp[0], y: pp[1], z: pp[2] }

    const horizon = computeSunHorizon(observer, planetCenter, parentBody.radius, SCRATCH_SUN, SUN_ANGULAR_RADIUS)
    const column = samplerRef.current.sample({
      observer,
      planetCenter,
      planetRadius: parentBody.radius,
      atmosphereThickness: atmo.shellHeight,
      sunDirection: SCRATCH_SUN,
      scaleHeight: atmo.rayleigh.scaleHeight,
    })
    limitRef.current = limitingMagnitude(horizon.altitude, column.airAbove)
  })

  return <MagnitudeStars radius={STAR_SHELL_RADIUS} limitRef={limitRef} />
}
