import { useEffect, useMemo } from 'react'
import { CanvasTexture, SpriteMaterial, SRGBColorSpace } from 'three'

/** Canvas pixels; the dot is in the middle, so the sprite's own centre marks the point. */
const WIDTH = 512
const HEIGHT = 64
/** Share of the view's height, whatever the distance. */
const SIZE = 0.035

/** A dot with its name to one side, drawn over everything and the same size at any distance. */
export function DebugMarker({ position, label, color, side = 'right', opacity = 1 }: {
  position: [number, number, number]
  label: string
  color: string
  side?: 'left' | 'right'
  opacity?: number
}) {
  const material = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = WIDTH
    canvas.height = HEIGHT
    const context = canvas.getContext('2d')!
    const way = side === 'left' ? -1 : 1
    context.lineWidth = 8
    context.lineJoin = 'round'
    context.strokeStyle = 'rgba(0,0,0,0.8)'
    context.fillStyle = color
    context.beginPath()
    context.arc(WIDTH / 2, HEIGHT / 2, 12, 0, Math.PI * 2)
    context.stroke()
    context.fill()
    context.font = 'bold 32px monospace'
    context.textAlign = side === 'left' ? 'right' : 'left'
    context.textBaseline = 'middle'
    context.strokeText(label, WIDTH / 2 + way * 26, HEIGHT / 2)
    context.fillText(label, WIDTH / 2 + way * 26, HEIGHT / 2)
    const map = new CanvasTexture(canvas)
    map.colorSpace = SRGBColorSpace
    // Writes depth where there is ink, or the atmosphere paints the sky over it.
    return new SpriteMaterial({ map, sizeAttenuation: false, depthTest: false, depthWrite: true, alphaTest: 0.25, opacity })
  }, [label, color, side, opacity])
  // R3F doesn't own a material passed as a prop.
  useEffect(() => () => {
    material.map?.dispose()
    material.dispose()
  }, [material])

  return <sprite position={position} material={material} scale={[SIZE * WIDTH / HEIGHT, SIZE, 1]} renderOrder={1} />
}
