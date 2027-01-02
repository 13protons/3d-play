/** How a part looks, for the flight and for the workshop. */
import { Suspense, useMemo } from 'react'
import { Detailed, useGLTF } from '@react-three/drei'
import { DoubleSide, FrontSide, Mesh } from 'three'
import type { Material } from 'three'
import type { PartRender } from '../sim/vehicle/parts'
import { PartMeshBoundary } from './PartMeshBoundary'
import { PART_ENV_MAP_INTENSITY, applyPartEnvMap, createPartEnvMap } from './partEnvMap'
import { partMeshUrl, usesBakedMesh } from './partMesh'

/** Metres. A metre is then about 14 pixels on a screen 1080 pixels high. shortcut: taller screens show the change more, go by pixels if it is seen */
const FAR_MESH_DISTANCE = 80

/**
 * Something for the part metals to reflect. Scoped to the baked parts' own
 * materials rather than scene.environment so the planet, terrain and sky are
 * untouched — see partEnvMap.ts.
 */
const PART_ENV_MAP = createPartEnvMap()

/** A part at its true size: its mesh if it has one, else a plain shape. */
export function PartModel({ meshId, farMeshId, render }: { meshId?: string; farMeshId?: string; render: PartRender }) {
  return usesBakedMesh({ meshId }) ? <BakedPart meshId={meshId!} farMeshId={farMeshId} render={render} /> : <PartShape render={render} />
}

/**
 * A baked .glb part loaded by meshId. Materials travel with the asset.
 * Suspense covers loading; the boundary covers failure, degrading to the same
 * primitive an un-baked part would render. Keyed on meshId so a cached load
 * failure can't retry-loop.
 */
function BakedPart({ meshId, farMeshId, render }: { meshId: string; farMeshId?: string; render: PartRender }) {
  return (
    <PartMeshBoundary key={meshId} meshId={meshId} fallback={<PartShape render={render} />}>
      <Suspense fallback={null}>
        {farMeshId ? (
          <Detailed distances={[0, FAR_MESH_DISTANCE]}>
            <BakedPartMesh meshId={meshId} />
            <BakedPartMesh meshId={farMeshId} />
          </Detailed>
        ) : (
          <BakedPartMesh meshId={meshId} />
        )}
      </Suspense>
    </PartMeshBoundary>
  )
}

/** Loads and clones the baked .glb; suspends while loading (see BakedPart's boundary). */
function BakedPartMesh({ meshId }: { meshId: string }) {
  const { scene } = useGLTF(partMeshUrl(meshId))
  const object = useMemo(() => {
    const clone = scene.clone(true)
    // glTF carries no environment, so the baked metals arrive with envMap null.
    // Attach ours here, per loaded asset, instead of scene-wide.
    applyPartEnvMap(clone, PART_ENV_MAP, PART_ENV_MAP_INTENSITY)
    clone.traverse((child) => {
      child.castShadow = child.receiveShadow = true
      // One-sided meshes cast by the side away from the sun, so that the lit side doesn't shade itself in stripes. The
      // two-sided ones, all engine bells, have their faces turned inward: for them that is the front.
      if (child instanceof Mesh && (child.material as Material).side === DoubleSide) (child.material as Material).shadowSide = FrontSide
    })
    return clone
  }, [scene])
  return <primitive object={object} />
}

/** A single part's mesh, oriented so its length runs along the part's local +Z. */
function PartShape({ render }: { render: PartRender }) {
  const radius = render.radius ?? 1.5
  const length = render.length ?? 4
  const color = render.color ?? '#cccccc'
  return (
    <mesh rotation={[Math.PI / 2, 0, 0]} castShadow receiveShadow>
      {render.shape === 'box' ? (
        <boxGeometry args={[radius * 2, length, radius * 2]} />
      ) : render.shape === 'cone' ? (
        <coneGeometry args={[radius, length, 16]} />
      ) : (
        <cylinderGeometry args={[radius, radius, length, 16]} />
      )}
      <meshStandardMaterial color={color} />
    </mesh>
  )
}
