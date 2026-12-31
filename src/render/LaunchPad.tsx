import { useMemo } from 'react'
import type { Vector3 } from 'three'
import { BLOCK, SLAB } from '../sim/terrain/launchPad'
import type { BodyMeta } from '../state/trajectories'
import { BodyMaterial } from './BodyMaterial'
import { RENDER_LAYERS } from './renderLayers'

/** Metres the concrete is drawn over the ground inside it, so that the two do not flicker. */
const OVER = 0.03
/** Metres it goes on below the levelled ground. */
const FOUNDATION = 1

/** The concrete a launch starts from, with the levelled ground at 0. The ground inside it, which craft stand on, is raised by `withPad`. */
export function LaunchPad({ body, up }: { body: BodyMeta; up: Vector3 }) {
  const concrete = useMemo(() => ({ ...body, texture: undefined, color: '#7a8390' }), [body])
  const block = useMemo(() => ({ ...body, texture: undefined, color: '#5b636e' }), [body])

  return ([[SLAB, concrete], [BLOCK, block]] as const).map(([{ half, top }, material]) => (
    <mesh key={half} layers={RENDER_LAYERS.terrainOverlay} position={[0, (top + OVER - FOUNDATION) / 2, 0]}>
      <boxGeometry args={[2 * half, top + OVER + FOUNDATION, 2 * half]} />
      <BodyMaterial body={material} rim="none" standing={up} />
    </mesh>
  ))
}
