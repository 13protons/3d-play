/** The name of something near the player's craft and how far off it is, drawn over the flight view. */
import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Html } from '@react-three/drei'
import { Vector3, type Group } from 'three'
import { labelDistance } from './labelDistance'

const place = new Vector3()

const GREEN = '#39ff6a'

/** Goes where the thing is; the scene's origin is the player's craft. `textOn` keeps the pad's text clear of a stage that falls back to it. */
export function DistanceLabel({ name, height = 0, textOn = 'right' }: { name: string; height?: number; textOn?: 'left' | 'right' }) {
  const anchorRef = useRef<Group>(null)
  const targetRef = useRef<HTMLDivElement>(null)
  const distanceRef = useRef<HTMLDivElement>(null)
  useFrame(() => {
    if (!anchorRef.current || !targetRef.current || !distanceRef.current) return
    const distance = labelDistance(anchorRef.current.getWorldPosition(place).length())
    targetRef.current.style.display = distance ? 'block' : 'none'
    if (distance && distanceRef.current.textContent !== distance) distanceRef.current.textContent = distance
  })
  return (
    <group ref={anchorRef} position={[0, height, 0]}>
      {/* Under the instruments and menus. */}
      <Html center zIndexRange={[0, 0]} style={{ pointerEvents: 'none' }}>
        <div ref={targetRef} style={{ display: 'none', position: 'relative', width: 28, height: 28 }}>
          {/* Dark under the green, so that it also shows on bright ground. */}
          <svg viewBox="0 0 28 28" width={28} height={28} fill="none" style={{ display: 'block' }}>
            {([['rgba(0,0,0,0.6)', 4], [GREEN, 1.5]] as const).map(([color, width]) => (
              <path key={color} stroke={color} strokeWidth={width} d="M2 9V2H9M19 2H26V9M26 19V26H19M9 26H2V19" />
            ))}
          </svg>
          <div
            style={{
              position: 'absolute',
              top: 2,
              [textOn === 'right' ? 'left' : 'right']: 34,
              textAlign: textOn === 'right' ? 'left' : 'right',
              color: GREEN,
              font: '10px/12px monospace',
              whiteSpace: 'nowrap',
              textShadow: '0 0 2px #000, 0 0 2px #000, 0 0 4px #000',
            }}
          >
            <div>{name}</div>
            <div ref={distanceRef} />
          </div>
        </div>
      </Html>
    </group>
  )
}
