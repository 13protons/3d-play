import { Suspense, useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Detailed, useGLTF } from '@react-three/drei'
import { MeshBasicMaterial, Vector3 } from 'three'
import type { LOD, Mesh, MeshStandardMaterial } from 'three'
import type { BodyMeta } from '../state/trajectories'
import { BodyMaterial } from './BodyMaterial'
import { Loading } from './Loading'
import { PartMeshBoundary } from './PartMeshBoundary'
import { RENDER_LAYERS } from './renderLayers'
import { Glow } from './Glow'
import { LAMPS, padLamps, placePadLamps } from './padLamps'
import { padShadowMap, stillShadow, stopShadow, towardSun } from './sunShadows'

const MODEL = '/models/launch-pad.glb'
const FAR_MODEL = '/models/launch-pad-far.glb'
/** Metres. The far model's texture is then as fine as the pixels of a screen 1080 pixels high. */
const FAR_DISTANCE = 300
/** A ball around the slab, the tower and the lamps. */
const CASTERS = { height: 15, radius: 73 }
/** Metres; a little more than the camera may be from a craft. */
const SHADOW_SEEN_WITHIN = 15_000

/** The launch complex, with the levelled ground at 0. Craft stand on its deck by `padTop`. Made by scripts/parts/launch_pad.py. */
export function LaunchPad({ body, up }: { body: BodyMeta; up: Vector3 }) {
  const groupRef = useRef<LOD>(null)
  const middle = useMemo(() => new Vector3(), [])
  const aim = useMemo(() => stillShadow(), [])
  const level = useRef(0)
  useFrame(() => {
    if (!groupRef.current) return
    if (groupRef.current.getCurrentLevel() !== level.current) {
      level.current = groupRef.current.getCurrentLevel()
      // The picture is of the other model.
      padShadowMap.light.shadow.needsUpdate = true
    }
    placePadLamps(groupRef.current.matrixWorld, up.dot(towardSun))
    middle.setFromMatrixPosition(groupRef.current.matrixWorld)
    if (middle.length() < SHADOW_SEEN_WITHIN) aim(padShadowMap, middle.addScaledVector(up, CASTERS.height), CASTERS.radius, groupRef.current.matrixWorld)
    else stopShadow(padShadowMap)
  })
  useEffect(() => () => {
    stopShadow(padShadowMap)
    padLamps.on.value = 0
  }, [])
  return (
    <PartMeshBoundary meshId="launch-pad" fallback={null}>
      <Suspense fallback={<Loading />}>
        {/* Models have +Z up. */}
        <Detailed distances={[0, FAR_DISTANCE]} ref={groupRef} rotation={[-Math.PI / 2, 0, 0]}>
          <PadModel url={MODEL} body={body} up={up} />
          <PadModel url={FAR_MODEL} body={body} up={up} />
        </Detailed>
        <group rotation={[-Math.PI / 2, 0, 0]}>{LAMPS.map((lamp, i) => <Glow key={i} kind="flood" at={lamp.toArray()} />)}</group>
      </Suspense>
    </PartMeshBoundary>
  )
}

function PadModel({ url, body, up }: { url: string; body: BodyMeta; up: Vector3 }) {
  const { scene } = useGLTF(url)
  const plain = useMemo(() => ({ ...body, texture: undefined }), [body])
  const mesh = scene.getObjectByProperty('isMesh', true) as Mesh
  const worn = mesh.material as MeshStandardMaterial
  const caster = useMemo(() => new MeshBasicMaterial({ map: worn.map, alphaTest: 0.5 }), [worn])
  return (
    <mesh geometry={mesh.geometry} layers={RENDER_LAYERS.terrainOverlay}>
      <BodyMaterial body={plain} rim="none" standing={up} worn={worn} />
      {/* A plain stand-in casts, as the shadow pass would work out all of BodyMaterial, which reads the shadow. */}
      <mesh geometry={mesh.geometry} layers={RENDER_LAYERS.padShadow} material={caster} castShadow />
    </mesh>
  )
}
