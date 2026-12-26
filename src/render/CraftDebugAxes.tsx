import { WebGPULine } from './WebGPULine'
import { craftDebugAeroForceSegment, craftDebugAxisSegments } from './rotation'

interface CraftDebugAxesProps {
  length: number
  aeroForceWorld?: [number, number, number]
  orientation?: [number, number, number, number]
}

export function CraftDebugAxes({ length, aeroForceWorld, orientation }: CraftDebugAxesProps) {
  const axes = craftDebugAxisSegments(length)
  const aeroForce = craftDebugAeroForceSegment(aeroForceWorld, orientation)

  // Lines write depth so the atmosphere sees them as near, not as stars to hide behind the sky.
  return (
    <group>
      <WebGPULine points={axes.x} color="#ff6b6b" lineWidth={2} depthWrite depthTest={false} />
      <WebGPULine points={axes.y} color="#7dff7a" lineWidth={2} depthWrite depthTest={false} />
      <WebGPULine points={axes.z} color="#5ecbff" lineWidth={2} depthWrite depthTest={false} />
      <WebGPULine points={axes.thrust} color="#ffffff" lineWidth={3} depthWrite depthTest={false} />
      <mesh position={axes.cot}>
        <sphereGeometry args={[0.16, 12, 8]} />
        <meshBasicMaterial color="#ff8a18" depthTest={false} />
      </mesh>
      <mesh>
        <sphereGeometry args={[0.12, 12, 8]} />
        <meshBasicMaterial color="#ffffff" depthTest={false} />
      </mesh>
      {aeroForce && <WebGPULine points={aeroForce} color="#ff4df8" lineWidth={4} depthWrite depthTest={false} />}
    </group>
  )
}
