import { useMemo } from 'react'
import type { Vector3 } from 'three'
import { BLOCK, SLAB } from '../sim/terrain/launchPad'
import type { BodyMeta } from '../state/trajectories'
import { BodyMaterial } from './BodyMaterial'
import { RENDER_LAYERS } from './renderLayers'

/** Metres the concrete goes on below the levelled ground, for where that is drawn coarsely. */
const FOUNDATION = 6
/** The flame trench runs from north to south through the block, under a deck with a hole for the exhaust. */
const TRENCH = { width: 10, deck: 1.5, hole: 3 }

/** The boxes are laid out with the trench along x, and turned together. */
type Box = { size: [number, number, number]; at: [number, number, number]; tilt?: number }

const side = (BLOCK.half - TRENCH.width / 2)
const wallTop = BLOCK.top - TRENCH.deck
const deckAt = BLOCK.top - TRENCH.deck / 2
const beside = BLOCK.half - TRENCH.hole / 2
const slab: Box[] = [{ size: [2 * SLAB.half, SLAB.top + FOUNDATION, 2 * SLAB.half], at: [0, (SLAB.top - FOUNDATION) / 2, 0] }]
const block: Box[] = [-1, 1].flatMap((way): Box[] => [
  { size: [2 * BLOCK.half, wallTop, side], at: [0, wallTop / 2, way * (BLOCK.half - side / 2)] },
  { size: [beside, TRENCH.deck, 2 * BLOCK.half], at: [way * (BLOCK.half - beside / 2), deckAt, 0] },
  { size: [TRENCH.hole, TRENCH.deck, beside], at: [0, deckAt, way * (BLOCK.half - beside / 2)] },
])
/** Two plates that lean on each other under the hole, and turn the flame out of both ends. */
const deflector: Box[] = [-1, 1].map((way) => ({ size: [8, 0.6, TRENCH.width], at: [way * 2.9, 2.6, 0], tilt: -way * 0.7 }))
const PARTS = [[slab, '#7a8390'], [block, '#5b636e'], [deflector, '#33383f']] as const

/** The concrete a launch starts from, with the levelled ground at 0. Craft stand on it by `padTop`. */
export function LaunchPad({ body, up }: { body: BodyMeta; up: Vector3 }) {
  const concretes = useMemo(() => PARTS.map(([, color]) => ({ ...body, texture: undefined, color })), [body])

  return <group rotation={[0, Math.PI / 2, 0]}>{PARTS.map(([boxes], part) => boxes.map(({ size, at, tilt = 0 }, i) => (
    <mesh key={`${part}-${i}`} layers={RENDER_LAYERS.terrainOverlay} position={at} rotation={[0, 0, tilt]}>
      <boxGeometry args={size} />
      <BodyMaterial body={concretes[part]} rim="none" standing={up} />
    </mesh>
  )))}</group>
}
