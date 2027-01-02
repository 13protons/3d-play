import { Suspense, useMemo } from 'react'
import { Detailed, useGLTF } from '@react-three/drei'
import type { Mesh, MeshStandardMaterial, Vector3 } from 'three'
import type { BodyMeta } from '../state/trajectories'
import { BodyMaterial } from './BodyMaterial'
import { PartMeshBoundary } from './PartMeshBoundary'
import { RENDER_LAYERS } from './renderLayers'

const MODEL = '/models/launch-pad.glb'
const FAR_MODEL = '/models/launch-pad-far.glb'
/** Metres. The far model's texture is then as fine as the pixels of a screen 1080 pixels high. */
const FAR_DISTANCE = 300

/** The launch complex, with the levelled ground at 0. Craft stand on its deck by `padTop`. Made by scripts/parts/launch_pad.py. */
export function LaunchPad({ body, up }: { body: BodyMeta; up: Vector3 }) {
  return (
    <PartMeshBoundary meshId="launch-pad" fallback={null}>
      <Suspense fallback={null}>
        {/* Models have +Z up. */}
        <Detailed distances={[0, FAR_DISTANCE]} rotation={[-Math.PI / 2, 0, 0]}>
          <PadModel url={MODEL} body={body} up={up} />
          <PadModel url={FAR_MODEL} body={body} up={up} />
        </Detailed>
      </Suspense>
    </PartMeshBoundary>
  )
}

function PadModel({ url, body, up }: { url: string; body: BodyMeta; up: Vector3 }) {
  const { scene } = useGLTF(url, undefined, undefined, sharpen)
  const plain = useMemo(() => ({ ...body, texture: undefined }), [body])
  const mesh = scene.getObjectByProperty('isMesh', true) as Mesh
  return (
    <mesh geometry={mesh.geometry} layers={RENDER_LAYERS.terrainOverlay}>
      <BodyMaterial body={plain} rim="none" standing={up} worn={mesh.material as MeshStandardMaterial} />
    </mesh>
  )
}
