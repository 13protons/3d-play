import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import type { Mesh } from 'three'
import { useTrajectoriesStore } from '../state/trajectories'
import { useVehicleStore } from '../state/vehicle'
import { buildBurst, type jointOf } from './burst'
import { sunlight } from './surroundings'

/** The burst where a dropped stage was joined. */
export function Separation({ vehicleId, joint }: { vehicleId: string; joint: NonNullable<ReturnType<typeof jointOf>> }) {
  const ref = useRef<Mesh>(null)
  const burst = useMemo(() => buildBurst(joint.radius), [joint])
  useEffect(() => () => burst.material.dispose(), [burst])
  useFrame(() => {
    const { vehicleControls, getSimTime } = useTrajectoriesStore.getState()
    const droppedAt = useVehicleStore.getState().models[vehicleId]?.droppedAt
    if (!ref.current || droppedAt === undefined) return
    ref.current.visible = burst.update(getSimTime() - droppedAt, vehicleControls[vehicleId]?.pressureRatio ?? 0, sunlight())
  })
  return <mesh ref={ref} position={joint.at} quaternion={joint.turn} geometry={burst.geometry} material={burst.material} frustumCulled={false} visible={false} />
}
