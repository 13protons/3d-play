import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Vector3 } from 'three'
import type { Group } from 'three'
import { evaluateCurve } from '../sim/curves'
import { toBodyFixed } from '../sim/terrain/bodyFrame'
import { standingAt } from '../sim/terrain/tile'
import { groundUnder } from '../state/terrain'
import { useTrajectoriesStore } from '../state/trajectories'
import { flameLight } from './flame'
import { DAYLIGHT } from './lighting'
import { RENDER_LAYERS } from './renderLayers'
import { buildSmoke } from './smokeTrail'
import { towardSun } from './sunShadows'

/** Pressure as a share of that at sea level. In thinner air the gas spreads too far to see. */
const LEAST_AIR = 0.02

const [up, way] = [new Vector3(), new Vector3()]

/** The smoke that the player's engines leave behind. */
export function Smoke() {
  const ref = useRef<Group>(null)
  const smoke = useMemo(() => buildSmoke(), [])
  useEffect(() => () => smoke.dispose(), [smoke])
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
    const air = vehicleControls[playerVehicleId]?.pressureRatio ?? 0
    const smokes = flameLight.candela.value > 0 && air > LEAST_AIR
    const here = above(time)
    const direction = toBodyFixed(here, body, time)
    const tile = smokes && body.hasTerrain ? groundUnder(body.id, direction) : undefined
    const ground = body.radius + (tile ? standingAt(tile, direction, body.radius) : 0)
    smoke.update(body, time, above, smokes ? flameLight.middle : null, { way: way.subVectors(flameLight.middle, flameLight.at.value).normalize(), thrust: vehicleControls[playerVehicleId]?.currentThrust ?? 0 }, ground, air)
    smoke.place(ref.current, here, 0.02 + 0.8 * DAYLIGHT * Math.max(0, up.set(...here).normalize().dot(towardSun)))
  })
  return (
    <group ref={ref} visible={false}>
      {[smoke.cloud, smoke.ends, smoke.column].map(({ geometry, material }, i) => (
        // Before the flames, which shine through it.
        <mesh key={i} geometry={geometry} material={material} layers={RENDER_LAYERS.vehicle} renderOrder={i - 3} frustumCulled={false} />
      ))}
    </group>
  )
}
