import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Vector3 } from 'three'
import type { Mesh } from 'three'
import { evaluateCurve } from '../sim/curves'
import { useTrajectoriesStore } from '../state/trajectories'
import { flameLight } from './flame'
import { DAYLIGHT } from './lighting'
import { buildPuffs } from './puffs'
import { RENDER_LAYERS } from './renderLayers'
import { towardSun } from './sunShadows'

/** Pressure as a share of that at sea level. In thinner air the gas spreads too far to see. */
const LEAST_AIR = 0.02

const up = new Vector3()

/** The smoke that the player's engines leave behind. */
export function Smoke() {
  const ref = useRef<Mesh>(null)
  const puffs = useMemo(() => buildPuffs(), [])
  useFrame(() => {
    const { vehicles, bodies, curves, playerVehicleId, vehicleControls, getSimTime } = useTrajectoriesStore.getState()
    const body = bodies[vehicles[playerVehicleId]?.parentId]
    const [craft, middle] = [curves[playerVehicleId], curves[body?.id]]
    if (!ref.current || !craft || !middle) return
    const above = (time: number): [number, number, number] => {
      const [a, b] = [evaluateCurve(craft, time), evaluateCurve(middle, time)]
      return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
    }
    const time = getSimTime()
    const smokes = flameLight.candela.value > 0 && (vehicleControls[playerVehicleId]?.pressureRatio ?? 0) > LEAST_AIR
    puffs.update(body, time, above, smokes ? flameLight.at.value : null)
    const here = above(time)
    puffs.place(ref.current, here, 0.02 + 0.8 * DAYLIGHT * Math.max(0, up.set(...here).normalize().dot(towardSun)))
  })
  return <mesh ref={ref} geometry={puffs.geometry} material={puffs.material} layers={RENDER_LAYERS.vehicle} frustumCulled={false} visible={false} />
}
