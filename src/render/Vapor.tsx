import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Vector3 } from 'three'
import type { Group } from 'three'
import { evaluateCurve } from '../sim/curves'
import { useTrajectoriesStore } from '../state/trajectories'
import { TUBE } from './flame'
import { RENDER_LAYERS } from './renderLayers'
import { buildCone, shoulders } from './shockCone'
import { towardSun } from './sunShadows'

const up = new Vector3()

/** The clouds around one craft near Mach 1, in the frame of its parts. */
export function Vapor({ vehicleId, parts }: { vehicleId: string; parts: Parameters<typeof shoulders>[0] }) {
  const ref = useRef<Group>(null)
  const cone = useMemo(() => buildCone(), [])
  const places = useMemo(() => shoulders(parts), [parts])
  useEffect(() => () => cone.material.dispose(), [cone])
  useFrame(() => {
    const { vehicles, curves, vehicleControls, getSimTime } = useTrajectoriesStore.getState()
    const controls = vehicleControls[vehicleId]
    const [craft, middle] = [curves[vehicleId], curves[vehicles[vehicleId]?.parentId]]
    if (!ref.current || !controls || !craft || !middle) return
    const [a, b] = [evaluateCurve(craft, getSimTime()), evaluateCurve(middle, getSimTime())]
    const sun = Math.max(0, up.set(a[0] - b[0], a[1] - b[1], a[2] - b[2]).normalize().dot(towardSun))
    ref.current.visible = cone.update(controls, 0.01 + 0.7 * Math.sqrt(sun))
  })
  return (
    <group ref={ref} userData={{ ownLayer: true }} visible={false}>
      {places.map(({ z, radius }) => (
        // Before the flames, which would otherwise show through the craft wherever a cloud is in front of it.
        <mesh key={z} position={[0, 0, z]} scale={radius} geometry={TUBE} material={cone.material} layers={RENDER_LAYERS.plume} renderOrder={-1} frustumCulled={false} />
      ))}
    </group>
  )
}
