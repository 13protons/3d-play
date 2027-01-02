/** The name of something near the player's craft and how far off it is, drawn over the flight view. */
import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Html } from '@react-three/drei'
import { Vector3, type Group } from 'three'
import { labelDistance } from './labelDistance'

const place = new Vector3()

/** Goes where the thing is; the scene's origin is the player's craft. */
export function DistanceLabel({ name, height = 0 }: { name: string; height?: number }) {
  const anchorRef = useRef<Group>(null)
  const textRef = useRef<HTMLDivElement>(null)
  useFrame(() => {
    if (!anchorRef.current || !textRef.current) return
    const distance = labelDistance(anchorRef.current.getWorldPosition(place).length())
    textRef.current.style.display = distance ? 'block' : 'none'
    const text = `${name}  ${distance}`
    if (textRef.current.textContent !== text) textRef.current.textContent = text
  })
  return (
    <group ref={anchorRef} position={[0, height, 0]}>
      {/* Under the instruments and menus. */}
      <Html center zIndexRange={[0, 0]} style={{ pointerEvents: 'none' }}>
        <div
          ref={textRef}
          style={{
            display: 'none',
            transform: 'translateY(-22px)',
            padding: '2px 6px',
            borderRadius: 3,
            background: 'rgba(0,0,0,0.75)',
            color: '#cfe0ff',
            font: '11px monospace',
            whiteSpace: 'pre',
          }}
        />
      </Html>
    </group>
  )
}
