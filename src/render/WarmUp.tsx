import { useRef, type RefObject } from 'react'
import { useFrame } from '@react-three/fiber'
import { BURST, BURST_SQUARES } from './burst'
import { RENDER_LAYERS } from './renderLayers'
import { loads } from './loads'
import type { TerrainTilesHandle } from './terrain/PlanetTerrainTiles'
import { useTrajectoriesStore } from '../state/trajectories'
import { warm } from './warm'

/** Seconds between looks for something new, as models load late. */
const LOOK_EVERY = 0.5

/** Frames that the first view must stay whole: one shows what has just come, the next warms up what is hidden. */
const SETTLING = 4
/** Pixels that the ground may still be off when the loading screen goes; the rest sharpens unnoticed. */
const GROUND_ERROR = 40

/** Whether the craft and all around it is there to be seen. */
function isWhole(ground: TerrainTilesHandle | null): boolean {
  const { playerVehicleId, curves, vehicleControls, vehicles, bodies } = useTrajectoriesStore.getState()
  if (!playerVehicleId) return true
  // The Sun has no ground to wait for.
  const error = bodies[vehicles[playerVehicleId]?.parentId ?? '']?.emissive ? 0 : ground?.errorPixels() ?? Infinity
  return loads.waiting === 0 && !!curves[playerVehicleId] && !!vehicleControls[playerVehicleId] && error <= GROUND_ERROR
}

/** Gets what is still hidden ready to be drawn while the mission starts, or the game would stand still when it first shows, such as at staging. */
export function WarmUp({ tilesRef }: { tilesRef: RefObject<TerrainTilesHandle | null> }) {
  const state = useRef({ known: new WeakSet(), wait: 0, whole: 0, back: null as null | (() => void) })
  // Between what sets this frame's visibility and the render pipeline, and then after that.
  useFrame(({ scene }, delta) => {
    state.current.wait -= delta
    if (state.current.wait > 0) return
    state.current.wait = LOOK_EVERY
    state.current.back = warm(scene, state.current.known)
  }, 0.5)
  useFrame(() => {
    state.current.back?.()
    state.current.back = null
    if (useTrajectoriesStore.getState().scene !== 'known') return
    state.current.whole = isWhole(tilesRef.current) ? state.current.whole + 1 : 0
    if (state.current.whole === 1) state.current.wait = 0
    if (state.current.whole === SETTLING) useTrajectoriesStore.setState({ scene: 'ready' })
  }, 2)
  // No burst exists before the first staging.
  return <mesh geometry={BURST_SQUARES} material={BURST} layers={RENDER_LAYERS.vehicle} visible={false} />
}
