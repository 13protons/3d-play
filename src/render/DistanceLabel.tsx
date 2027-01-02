/** The name of something near the player's craft and how far off it is, drawn over the flight view. */
import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Html } from '@react-three/drei'
import { Vector3, type Group } from 'three'
import { labelDistance } from './labelDistance'

const place = new Vector3()

/** Of an old computer screen. */
const GREEN = '#00ff41'

/** Goes where the thing is; the scene's origin is the player's craft. `textAt` keeps the pad's text clear of a stage that falls back to it. */
export function DistanceLabel({ name, height = 0, textAt = 'below' }: { name: string; height?: number; textAt?: 'above' | 'below' }) {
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
        <div ref={targetRef} style={{ display: 'none', position: 'relative', width: 32, height: 32 }}>
          {/* Dark under the green, so that it also shows on bright ground. */}
          <svg viewBox="0 0 32 32" width={32} height={32} fill="none" style={{ display: 'block' }}>
            {([['rgba(0,0,0,0.7)', 4, 'square'], [GREEN, 2.5, 'butt']] as const).map(([color, width, cap]) => (
              <path key={color} stroke={color} strokeWidth={width} strokeLinecap={cap} d="M9 3.9A14 14 0 0 1 23 3.9M28.1 9A14 14 0 0 1 28.1 23M23 28.1A14 14 0 0 1 9 28.1M3.9 23A14 14 0 0 1 3.9 9" />
            ))}
          </svg>
          <div
            style={{
              position: 'absolute',
              [textAt === 'below' ? 'top' : 'bottom']: 35,
              left: '50%',
              transform: 'translateX(-50%)',
              textAlign: 'center',
              color: GREEN,
              font: '9px/10px monospace',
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
