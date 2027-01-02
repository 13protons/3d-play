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

import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Euler, Matrix4, Quaternion, Sprite } from 'three'
import type { Group, Mesh, Object3D } from 'three'
import { useVehicleStore } from '../state/vehicle'
import { useTrajectoriesStore } from '../state/trajectories'
import { useModeStore } from '../state/mode'
import { resolvePartTransforms } from '../sim/vehicle/aggregation'
import type { EngineModule, FinModule, PartDefinition, PartLamp, PartRender } from '../sim/vehicle/parts'
import { type Mat3, type Vec3, mat3MulVec, vec3Add } from '../sim/vehicle/mat3'
import { RENDER_LAYERS } from './renderLayers'
import { reflectSurroundings } from './surroundings'
import { countRender } from './perfCounters'
import { allFinite } from './finite'
import { FlightDebugOverlay, type DebugEngine } from './FlightDebugOverlay'
import { FIN_THICKNESS } from './partMesh'
import { PartModel } from './PartModel'
import { Glow } from './Glow'
import { jointOf } from './burst'
import { Separation } from './Separation'
import { Vapor } from './Vapor'
import { craftHeat, playerHeat, type Heat } from './heat'
import { buildFlame, burn, FLAME_MIDDLE, flameCandela, flameLight, TUBE, type Flame } from './flame'
import { nozzleOf } from '../sim/vehicle/nozzle'

const DEFAULT_RENDER: PartRender = { shape: 'cylinder', radius: 1.5, length: 4, color: '#cccccc' }

const SWING = new Quaternion()
const ANGLES = new Euler()

interface PlacedPart {
  instanceId: string
  position: Vec3
  quaternion: [number, number, number, number]
  render: PartRender
  meshId?: string
  farMeshId?: string
  lamps?: PartLamp[]
  /** Engine geometry when this part has an engine module. */
  engine?: { module: EngineModule, pushesAt: Vec3, direction: Vec3, stage: number, nozzle: { exitZ: number, exitRadius: number }, flame: Flame, turned: Quaternion }
  fin?: FinModule
  heat: Heat
}

export function Vessel({ vehicleId }: { vehicleId: string }) {
  countRender('Vessel')
  const groupRef = useRef<Group>(null)
  const comRef = useRef<Group>(null)
  const flames = useRef<Map<string, { mesh: Mesh, engine: NonNullable<PlacedPart['engine']> }>>(new Map())
  const fins = useRef(new Map<string, Mesh>())
  const model = useVehicleStore((s) => s.models[vehicleId])
  const showDebug = useModeStore((s) => s.showRotationAxes)
  const parts = model?.parts
  const defs = useMemo(() => new Map<string, PartDefinition>(model?.partDefs ?? []), [model?.partDefs])

  const heats = useMemo(() => craftHeat(useTrajectoriesStore.getState().debris.includes(vehicleId) ? playerHeat.current : undefined), [vehicleId])
  useEffect(() => {
    if (vehicleId === useTrajectoriesStore.getState().playerVehicleId) playerHeat.current = heats
  }, [vehicleId, heats])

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
          lamps: def.lamps,
          heat: heats.of(p.instanceId, engineMod && nozzleOf(def)),
          fin: def.modules.find((m) => m.kind === 'fin'),
          engine: engineMod && engineMod.kind === 'engine'
            ? {
                module: engineMod,
                pushesAt: vec3Add(t.position, mat3MulVec(t.rotation, engineMod.position ?? [0, 0, 0])),
                direction: mat3MulVec(t.rotation, normalize(engineMod.thrustDirection ?? [0, 0, 1])),
                stage: p.lights ?? p.stage,
                nozzle: nozzleOf(def),
                flame: buildFlame(nozzleOf(def).exitRadius),
                turned: new Quaternion(...quaternionFromMat3(t.rotation)),
              }
            : undefined,
        }
      })
      .filter((p): p is PlacedPart => p !== null)
  }, [parts, defs, heats])
  const droppedAt = model?.droppedAt
  const joint = useMemo(() => (parts && droppedAt !== undefined ? jointOf(parts, defs) : null), [parts, defs, droppedAt])

  useEffect(() => () => placed.forEach((p) => p.engine?.flame.material.dispose()), [placed])
  useEffect(() => () => void (flameLight.candela.value = 0), [])

  // Engine geometry for the debug overlay (body frame).
  const debugEngines = useMemo<DebugEngine[]>(
    () => placed.filter((p) => p.engine).map((p) => ({ position: p.engine!.pushesAt, direction: p.engine!.direction, stage: p.engine!.stage })),
    [placed],
  )

  useFrame(() => {
    const group = groupRef.current
    if (!group) return
    prepare(group)
    const { vehicleControls, getSimTime } = useTrajectoriesStore.getState()
    const controls = vehicleControls[vehicleId]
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
    // An engine burns from the stage it lights in, while the throttle is up.
    // shortcut: shown until it is dropped even if its own section is dry while others burn; have the worker name the firing ones once sections can hang side by side.
    const stage = controls.currentStage ?? 0
    const lit = controls.throttle > 0 && controls.currentThrust !== 0 && controls.surfaceState !== 'crashed'
    for (const [id, angle] of controls.finAngles ?? []) {
      const fin = fins.current.get(id)
      if (fin) fin.rotation.x = angle
    }
    const burning = [...flames.current].filter(([, { engine, mesh }]) => (mesh.visible = lit && engine.stage <= stage))
    heats.update(getSimTime(), controls, new Map(burning.map(([id]) => [id, controls.throttle])))
    for (const [id, { mesh, engine }] of burning) {
      mesh.layers.set(RENDER_LAYERS.plume)
      burn(engine.flame, engine.module, controls.throttle, controls.pressureRatio ?? 0, burning.length === 1)
      // Swung about the craft's axes, as the engine pushes (see deflectDirection).
      const [gx, gy] = controls.gimbalAngles?.find(([swung]) => swung === id)?.[1] ?? [0, 0]
      mesh.quaternion.copy(engine.turned).invert().multiply(SWING.setFromEuler(ANGLES.set(gx, gy, 0, 'YXZ'))).multiply(engine.turned)
    }
    if (vehicleId !== useTrajectoriesStore.getState().playerVehicleId) return
    flameLight.candela.value = burning.reduce((sum, [, { engine }]) => sum + flameCandela(engine.nozzle.exitRadius, controls.throttle), 0)
    burning[0]?.[1].mesh.localToWorld(flameLight.at.value.set(0, 0, 0))
    burning[0]?.[1].mesh.localToWorld(flameLight.middle.set(0, 0, -FLAME_MIDDLE))
  })

  if (!parts) return null

  return (
    <group ref={groupRef}>
      <group ref={comRef}>
        {placed.map((p) => (
          <group
            key={p.instanceId}
            userData={{ heat: p.heat }}
            position={[p.position[0], p.position[1], p.position[2]]}
            quaternion={[p.quaternion[0], p.quaternion[1], p.quaternion[2], p.quaternion[3]]}
          >
            {p.lamps?.map(({ kind, position }, i) => <Glow key={i} kind={kind} at={position} />)}
            {p.fin ? (
              <mesh
                castShadow
                receiveShadow
                ref={(m) => {
                  if (m) fins.current.set(p.instanceId, m)
                  else fins.current.delete(p.instanceId)
                }}
              >
                <boxGeometry args={[p.fin.span, FIN_THICKNESS, p.fin.chord]} />
                <meshStandardMaterial color={p.render.color ?? '#cccccc'} />
              </mesh>
            ) : (
              <PartModel meshId={p.meshId} farMeshId={p.farMeshId} render={p.render} />
            )}
            {p.engine && (
              <mesh
                ref={(m) => {
                  if (m) flames.current.set(p.instanceId, { mesh: m, engine: p.engine! })
                  else flames.current.delete(p.instanceId)
                }}
                position={[0, 0, p.engine.nozzle.exitZ]}
                geometry={TUBE}
                material={p.engine.flame.material}
                // Its shader makes it far larger than its geometry says.
                frustumCulled={false}
                visible={false}
              />
            )}
          </group>
        ))}
        <Vapor vehicleId={vehicleId} parts={placed} />
        {joint && <Separation vehicleId={vehicleId} joint={joint} />}
      </group>
      {showDebug && (
        <FlightDebugOverlay vehicleId={vehicleId} engines={debugEngines} />
      )}
    </group>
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

/** Made anew every frame, as models load late and swap with distance. */
function prepare(object: Object3D, heat?: Heat) {
  // Lamps are drawn with the flames.
  if (object instanceof Sprite) return
  if (object.userData.ownLayer) return
  object.layers.set(RENDER_LAYERS.vehicle)
  reflectSurroundings(object)
  heat = object.userData.heat ??= heat
  for (const child of object.children) prepare(child, heat)
}
