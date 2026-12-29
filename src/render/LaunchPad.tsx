import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Matrix4, Vector3 } from 'three'
import type { Group } from 'three'
import { evaluateCurve } from '../sim/curves'
import { fromBodyFixed } from '../sim/terrain/bodyFrame'
import { BLOCK, padFrame, SLAB } from '../sim/terrain/launchPad'
import type { LaunchPad as Pad } from '../sim/terrain/launchPad'
import { useTrajectoriesStore } from '../state/trajectories'
import type { BodyMeta } from '../state/trajectories'
import { BodyMaterial } from './BodyMaterial'
import { RENDER_LAYERS } from './renderLayers'

/** Metres the concrete is drawn over the ground inside it, so that the two do not flicker. */
const OVER = 0.03
/** Metres it goes on below the levelled ground. */
const FOUNDATION = 1

const basis = new Matrix4()

/** The concrete a launch starts from. The ground inside it, which craft stand on, is raised by `withPad`. */
export function LaunchPad({ body, pad, vehicleId }: { body: BodyMeta; pad: Pad; vehicleId: string }) {
  const groupRef = useRef<Group>(null)
  const frame = useMemo(() => padFrame(pad), [pad])
  const up = useMemo(() => new Vector3(), [])
  const concrete = useMemo(() => ({ ...body, texture: undefined, color: '#7a8390' }), [body])
  const block = useMemo(() => ({ ...body, texture: undefined, color: '#5b636e' }), [body])

  useFrame(() => {
    const group = groupRef.current
    const { curves, getSimTime } = useTrajectoriesStore.getState()
    if (!group || !curves[body.id] || !curves[vehicleId]) return
    const time = getSimTime()
    const [bodyAt, craftAt] = [curves[body.id], curves[vehicleId]].map((curve) => evaluateCurve(curve, time))
    const [out, east, north] = [frame.up, frame.east, frame.north].map((way) => fromBodyFixed(way, body, time))
    up.set(...out)
    basis.makeBasis(new Vector3(...east), up, new Vector3(...north).negate())
    group.quaternion.setFromRotationMatrix(basis)
    const reach = body.radius + pad.height
    group.position.set(...out.map((way, i) => bodyAt[i] - craftAt[i] + way * reach) as [number, number, number])
  })

  return (
    <group ref={groupRef}>
      {([[SLAB, concrete], [BLOCK, block]] as const).map(([{ half, top }, material]) => (
        <mesh key={half} layers={RENDER_LAYERS.terrainOverlay} position={[0, (top + OVER - FOUNDATION) / 2, 0]}>
          <boxGeometry args={[2 * half, top + OVER + FOUNDATION, 2 * half]} />
          <BodyMaterial body={material} rim="none" standing={up} />
        </mesh>
      ))}
    </group>
  )
}
