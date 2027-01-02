import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import type { Mesh } from 'three'
import { useTrajectoriesStore } from '../state/trajectories'
import { useVehicleStore } from '../state/vehicle'
import { buildBurst } from './burst'
import type { shoulders } from './shockCone'
import { sunlightOn } from './sunlight'

/** The burst at the upper end of a dropped stage, where it was joined. */
export function Separation({ vehicleId, parts }: { vehicleId: string; parts: Parameters<typeof shoulders>[0] }) {
  const ref = useRef<Mesh>(null)
  const { z, radius } = useMemo(
    () => parts.map(({ position, render }) => ({ z: position[2] + (render.length ?? 1) / 2, radius: render.radius ?? 1 })).reduce((a, b) => (b.z > a.z ? b : a)),
    [parts],
  )
  const burst = useMemo(() => buildBurst(radius), [radius])
  useEffect(() => () => burst.material.dispose(), [burst])
  useFrame(() => {
    const { vehicleControls, getSimTime } = useTrajectoriesStore.getState()
    const droppedAt = useVehicleStore.getState().models[vehicleId]?.droppedAt
    if (!ref.current || droppedAt === undefined) return
    ref.current.visible = burst.update(getSimTime() - droppedAt, vehicleControls[vehicleId]?.pressureRatio ?? 0, sunlightOn(vehicleId))
  })
  return <mesh ref={ref} position={[0, 0, z]} geometry={burst.geometry} material={burst.material} frustumCulled={false} visible={false} />
}
