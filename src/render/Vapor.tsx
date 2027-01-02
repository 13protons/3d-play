import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import type { Group } from 'three'
import { useTrajectoriesStore } from '../state/trajectories'
import { TUBE } from './flame'
import { buildCone, shoulders } from './shockCone'
import { sunlight } from './surroundings'

/** The clouds around one craft near Mach 1, in the frame of its parts. */
export function Vapor({ vehicleId, parts }: { vehicleId: string; parts: Parameters<typeof shoulders>[0] }) {
  const ref = useRef<Group>(null)
  const cone = useMemo(() => buildCone(), [])
  const places = useMemo(() => shoulders(parts), [parts])
  useEffect(() => () => cone.material.dispose(), [cone])
  useFrame(() => {
    const controls = useTrajectoriesStore.getState().vehicleControls[vehicleId]
    if (ref.current && controls) ref.current.visible = cone.update(controls, 0.01 + 0.7 * sunlight())
  })
  return (
    <group ref={ref} visible={false}>
      {places.map(({ z, radius }) => (
        <mesh key={z} position={[0, 0, z]} scale={radius} geometry={TUBE} material={cone.material} frustumCulled={false} />
      ))}
    </group>
  )
}
