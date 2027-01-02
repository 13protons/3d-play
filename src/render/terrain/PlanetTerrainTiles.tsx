import { useEffect, useImperativeHandle, useMemo, useRef } from 'react'
import type { Ref } from 'react'
import { useThree } from '@react-three/fiber'
import { Frustum, Matrix4, Vector3 } from 'three'
import type { Object3D, PerspectiveCamera } from 'three'
import { useModeStore } from '../../state/mode'
import { cancelGround, terrain } from '../../state/terrain'
import { useTrajectoriesStore } from '../../state/trajectories'
import type { BodyMeta } from '../../state/trajectories'
import { BodyMaterial } from '../BodyMaterial'
import { RENDER_LAYERS } from '../renderLayers'
import { buildInWorker } from './buildInWorker'
import { DrawnTiles } from './drawnTiles'
import { heightStretch, picturedShare, showsTerrainTiles } from './terrainLodPolicy'

const FINEST_WITHIN = 150
const MAX_TILES = 2000
const MAX_ERROR_PIXELS = 1.5

const point = new Vector3()
const projection = new Matrix4()
const frustum = new Frustum()

export interface TerrainTilesHandle {
  /**
   * Call it every frame of its view, with the body's turned and placed group. Returns whether the ground
   * is drawn by tiles; if not, draw the far sphere.
   */
  update(body: Object3D): boolean
  heightUnder: DrawnTiles['heightUnder']
  /** How far the drawn ground is off, in pixels at most; 0 when it is drawn without tiles, and endless before that is known. */
  errorPixels(): number
}

/** A body's ground in one view, as tiles. With `craft`, the scene's origin is a craft at this body. */
export function PlanetTerrainTiles({ ref, body, craft = false }: { ref: Ref<TerrainTilesHandle>; body: BodyMeta; craft?: boolean }) {
  const camera = useThree((s) => s.camera) as PerspectiveCamera
  const size = useThree((s) => s.size)
  const dpr = useThree((s) => s.viewport.dpr)
  const active = useModeStore((s) => s.activeView === (craft ? 'vehicle' : 'orbital'))
  const id = `view:${body.id}`
  const tiles = useMemo(() => new DrawnTiles({
    radius: body.radius,
    maxTiles: MAX_TILES,
    layer: craft ? RENDER_LAYERS.terrainOverlay : RENDER_LAYERS.baseBody,
    finestWithin: craft ? FINEST_WITHIN : 0,
  }, (tile, done) => buildInWorker(tile, body.radius, done)), [body.radius, craft])
  useEffect(() => () => tiles.dispose(), [tiles])
  // A hidden view draws no frames, so it cannot see to this in `update`.
  useEffect(() => active ? () => cancelGround(id) : undefined, [active, id])

  const errorPixels = useRef<() => number>(() => Infinity)
  useImperativeHandle(ref, () => ({
    update(group) {
      group.updateMatrixWorld()
      const eye = group.worldToLocal(point.copy(camera.position)).toArray()
      const halfHeight = Math.tan((camera.fov * Math.PI) / 360)
      const client = terrain()
      if (!showsTerrainTiles(body.radius, Math.hypot(...eye), halfHeight, craft || !!body.hasTerrain)) {
        client.cancel(id)
        tiles.clear()
        errorPixels.current = () => 0
        return false
      }
      errorPixels.current = () => tiles.errorRadians(eye) * size.height * dpr / (2 * halfHeight)
      const stretch = craft ? 1 : heightStretch(body.radius, Math.hypot(...eye), !!body.hasTerrain)
      client.want({
        id,
        bodyId: body.id,
        eye,
        path: craft ? [{ position: group.worldToLocal(point.set(0, 0, 0)).toArray(), secondsAhead: 0 }] : [],
        // Stretched ground shows its errors more, though for all of it there are not tiles enough.
        maxErrorRadians: MAX_ERROR_PIXELS * 2 * halfHeight / (size.height * dpr) / Math.sqrt(stretch),
        finestWithin: FINEST_WITHIN,
        maxTiles: MAX_TILES,
        cullBeyondHorizon: true,
        stretch,
      })
      if (!tiles.show(() => ({ tiles: client.drawable(id), maxErrorRadians: client.maxErrorRadians(id) }))) return false
      camera.updateMatrixWorld()
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      frustum.setFromProjectionMatrix(projection, camera.coordinateSystem, camera.reversedDepth)
      tiles.relief.water.follow(eye, useTrajectoriesStore.getState().getSimTime())
      tiles.place(group.matrixWorld, eye, frustum, stretch, picturedShare(body.radius, Math.hypot(...eye)))
      return true
    },
    heightUnder: (direction) => tiles.heightUnder(direction),
    errorPixels: () => errorPixels.current(),
  }), [body, camera, craft, dpr, id, size.height, tiles])

  return (
    <primitive object={tiles.group}>
      <BodyMaterial body={body} rim={craft ? 'none' : 'haze'} relief={tiles.relief} />
    </primitive>
  )
}
