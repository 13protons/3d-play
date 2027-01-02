/**
 * Assembles part meshes from the vehicle's render mirror (the outside copy of
 * the part tree in the vehicle store). Each part is placed at its body-frame
 * transform — resolved from the tree by the same pure helper the physics
 * aggregation uses — at true size (a scene unit is a metre), inside a group
 * that carries the craft's orientation. Staging deactivates parts in the store,
 * so they simply drop out of this render on the next React pass.
 *
 * When flight debug is on, the FlightDebugOverlay rides inside the same oriented
 * / CoM-pivoted / vehicle-layer group, so its markers line up with the craft.
 */

import { Suspense, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Detailed, useGLTF } from '@react-three/drei'
import { AdditiveBlending, DoubleSide, Matrix4, Quaternion } from 'three'
import type { Group, Mesh } from 'three'
import { useVehicleStore } from '../state/vehicle'
import { useTrajectoriesStore } from '../state/trajectories'
import { useModeStore } from '../state/mode'
import { resolvePartTransforms } from '../sim/vehicle/aggregation'
import type { FinModule, PartDefinition, PartRender } from '../sim/vehicle/parts'
import { type Mat3, type Vec3, mat3MulVec, vec3Add } from '../sim/vehicle/mat3'
import { RENDER_LAYERS } from './renderLayers'
import { countRender } from './perfCounters'
import { allFinite } from './finite'
import { FlightDebugOverlay, type DebugEngine } from './FlightDebugOverlay'
import { partMeshUrl, usesBakedMesh } from './partMesh'
import { PartMeshBoundary } from './PartMeshBoundary'
import { createPlumeTexture } from './plume'
import { PART_ENV_MAP_INTENSITY, applyPartEnvMap, createPartEnvMap } from './partEnvMap'
import { nozzleOf } from '../sim/vehicle/nozzle'

const DEFAULT_RENDER: PartRender = { shape: 'cylinder', radius: 1.5, length: 4, color: '#cccccc' }

/** Metres. */
const FIN_THICKNESS = 0.1

/** Metres. A metre is then about 14 pixels on a screen 1080 pixels high. shortcut: taller screens show the change more, go by pixels if it is seen */
const FAR_MESH_DISTANCE = 80

const PLUME_TEXTURE = createPlumeTexture()

/**
 * Something for the part metals to reflect. Scoped to the baked parts' own
 * materials rather than scene.environment so the planet, terrain and sky are
 * untouched — see partEnvMap.ts.
 */
const PART_ENV_MAP = createPartEnvMap()

interface PlacedPart {
  instanceId: string
  position: Vec3
  quaternion: [number, number, number, number]
  render: PartRender
  meshId?: string
  farMeshId?: string
  /** Engine geometry when this part has an engine module. */
  engine?: { pushesAt: Vec3, direction: Vec3, stage: number, nozzle: { exitZ: number, exitRadius: number } }
  fin?: FinModule
}

export function Vessel({ vehicleId }: { vehicleId: string }) {
  countRender('Vessel')
  const groupRef = useRef<Group>(null)
  const comRef = useRef<Group>(null)
  const flames = useRef<Map<string, { mesh: Mesh, stage: number }>>(new Map())
  const fins = useRef(new Map<string, Mesh>())
  const model = useVehicleStore((s) => s.models[vehicleId])
  const showDebug = useModeStore((s) => s.showRotationAxes)
  const parts = model?.parts
  const defs = useMemo(() => new Map<string, PartDefinition>(model?.partDefs ?? []), [model?.partDefs])

  // Resolve every part's pose once per structural change (staging), not per frame.
  const placed = useMemo<PlacedPart[]>(() => {
    if (!parts) return []
    const transforms = resolvePartTransforms(parts)
    return parts
      .filter((p) => p.active)
      .map((p): PlacedPart | null => {
        const t = transforms.get(p.instanceId)
        const def = defs.get(p.defId)
        if (!t || !def) return null
        const engineMod = def.modules.find((m) => m.kind === 'engine')
        const render = def.render ?? DEFAULT_RENDER
        return {
          instanceId: p.instanceId,
          position: t.position,
          quaternion: quaternionFromMat3(t.rotation),
          render,
          meshId: def.meshId,
          farMeshId: def.farMeshId,
          fin: def.modules.find((m) => m.kind === 'fin'),
          engine: engineMod && engineMod.kind === 'engine'
            ? {
                pushesAt: vec3Add(t.position, mat3MulVec(t.rotation, engineMod.position ?? [0, 0, 0])),
                direction: mat3MulVec(t.rotation, normalize(engineMod.thrustDirection ?? [0, 0, 1])),
                stage: p.stage,
                nozzle: nozzleOf(def),
              }
            : undefined,
        }
      })
      .filter((p): p is PlacedPart => p !== null)
  }, [parts, defs])

  // Engine geometry for the debug overlay (body frame).
  const debugEngines = useMemo<DebugEngine[]>(
    () => placed.filter((p) => p.engine).map((p) => ({ position: p.engine!.pushesAt, direction: p.engine!.direction, stage: p.engine!.stage })),
    [placed],
  )

  useFrame(() => {
    const group = groupRef.current
    if (!group) return
    setLayerRecursively(group, RENDER_LAYERS.vehicle)
    const controls = useTrajectoriesStore.getState().vehicleControls[vehicleId]
    if (!controls) return
    if (allFinite(controls.orientation)) {
      const [x, y, z, w] = controls.orientation
      group.quaternion.set(x, y, z, w)
    }
    // Pivot about the live CoM: the tracked position is the CoM, so offset the
    // parts by −CoM inside the rotated group.
    if (comRef.current) {
      const com = controls.centerOfMass
      if (com && allFinite(com)) comRef.current.position.set(-com[0], -com[1], -com[2])
      else if (!com) comRef.current.position.set(0, 0, 0)
    }
    // Each engine's flame fires only when its stage is the firing one and the
    // throttle is up — so the flame sits at the active stage's nozzle, not the
    // gap between stages (the old shared-ref bug).
    const stage = controls.currentStage ?? 0
    const lit = controls.throttle > 0
    for (const [id, angle] of controls.finAngles ?? []) {
      const fin = fins.current.get(id)
      if (fin) fin.rotation.x = angle
    }
    for (const f of flames.current.values()) {
      f.mesh.visible = lit && f.stage === stage
      f.mesh.layers.set(RENDER_LAYERS.plume)
    }
  })

  if (!parts) return null

  return (
    <group ref={groupRef}>
      <group ref={comRef}>
        {placed.map((p) => (
          <group
            key={p.instanceId}
            position={[p.position[0], p.position[1], p.position[2]]}
            quaternion={[p.quaternion[0], p.quaternion[1], p.quaternion[2], p.quaternion[3]]}
          >
            {p.fin ? (
              <mesh
                ref={(m) => {
                  if (m) fins.current.set(p.instanceId, m)
                  else fins.current.delete(p.instanceId)
                }}
              >
                <boxGeometry args={[p.fin.span, FIN_THICKNESS, p.fin.chord]} />
                <meshStandardMaterial color={p.render.color ?? '#cccccc'} />
              </mesh>
            ) : usesBakedMesh(p) ? (
              <BakedPart meshId={p.meshId!} farMeshId={p.farMeshId} render={p.render} />
            ) : (
              <PartShape render={p.render} />
            )}
            {p.engine && (() => {
              const { exitZ, exitRadius } = p.engine.nozzle
              const plumeLen = (p.render.radius ?? 1.5) * 3
              return (
                <mesh
                  ref={(m) => {
                    if (m) flames.current.set(p.instanceId, { mesh: m, stage: p.engine!.stage })
                    else flames.current.delete(p.instanceId)
                  }}
                  position={[0, 0, exitZ - plumeLen / 2]}
                  rotation={[-Math.PI / 2, 0, 0]}
                  visible={false}
                >
                  <coneGeometry args={[exitRadius, plumeLen, 20, 1, true]} />
                  <meshBasicMaterial
                    map={PLUME_TEXTURE}
                    color="#ffd0a0"
                    transparent
                    // The flame pass compares this depth with the scene's.
                    depthWrite
                    blending={AdditiveBlending}
                    side={DoubleSide}
                  />
                </mesh>
              )
            })()}
          </group>
        ))}
      </group>
      {showDebug && (
        <FlightDebugOverlay vehicleId={vehicleId} engines={debugEngines} />
      )}
    </group>
  )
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
    <mesh rotation={[Math.PI / 2, 0, 0]}>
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

/** Quaternion (x, y, z, w) from a row-major 3×3 rotation matrix. */
function quaternionFromMat3(m: Mat3): [number, number, number, number] {
  const matrix = new Matrix4().set(
    m[0], m[1], m[2], 0,
    m[3], m[4], m[5], 0,
    m[6], m[7], m[8], 0,
    0, 0, 0, 1,
  )
  const q = new Quaternion().setFromRotationMatrix(matrix)
  return [q.x, q.y, q.z, q.w]
}

function normalize(v: Vec3): Vec3 {
  const m = Math.hypot(v[0], v[1], v[2])
  return m > 0 ? [v[0] / m, v[1] / m, v[2] / m] : [0, 0, 1]
}

function setLayerRecursively(object: { layers: { set: (n: number) => void }, children: unknown[] }, layer: number) {
  object.layers.set(layer)
  for (const child of object.children) setLayerRecursively(child as typeof object, layer)
}
