import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import type { Group } from 'three'
import { useTrajectoriesStore } from '../state/trajectories'
import { TUBE } from './flame'
import { cloudOf, CONE_CLOUD, shoulders } from './shockCone'
import { sunlight } from './surroundings'

/** The clouds around one craft near Mach 1, in the frame of its parts. */
export function Vapor({ vehicleId, parts }: { vehicleId: string; parts: Parameters<typeof shoulders>[0] }) {
  const ref = useRef<Group>(null)
  const places = useMemo(() => shoulders(parts), [parts])
  useFrame(() => {
    const controls = useTrajectoriesStore.getState().vehicleControls[vehicleId]
    if (!ref.current || !controls) return
    const cloud = { ...cloudOf(controls), sunlight: 0.01 + 0.7 * sunlight() }
    ref.current.visible = cloud.density > 0
    for (const { userData } of ref.current.children) Object.assign(userData, cloud)
  })
  return (
    <group ref={ref} visible={false}>
      {places.map(({ z, radius }) => (
        <mesh key={z} position={[0, 0, z]} scale={radius} geometry={TUBE} material={CONE_CLOUD} frustumCulled={false} />
      ))}
    </group>
  )
}
