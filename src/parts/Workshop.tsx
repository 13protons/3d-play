/** Joins parts by hand, to try their attach points: hold one, move and turn it, and let go where its marker lights up. */
import { useMemo, useState, type ReactNode } from 'react'
import { Canvas } from '@react-three/fiber'
import { OrbitControls, TransformControls } from '@react-three/drei'
import { Quaternion, Vector3, type Group } from 'three'
import { PART_CATALOG } from '../data/partCatalog'
import { DebugMarker } from '../render/DebugMarker'
import { PartModel } from '../render/PartModel'
import { FIN_THICKNESS } from '../render/partMesh'
import { WebGPULine } from '../render/WebGPULine'
import { makeWebGPURenderer } from '../render/webgpuRenderer'
import { CATCH_TILT, REACH, facesOf, joinedPose, nearestJoint, wouldStick, type Face, type PlacedPart } from '../sim/vehicle/joints'
import type { PartDefinition } from '../sim/vehicle/parts'

interface BuiltPart { id: number; def: PartDefinition; position: Vector3; rotation: Quaternion; joint?: { parent: number; parentPoint: string; myPoint: string } }

const FREE = '#5ecbff'
const STICKS = '#7dff7a'
const TILTED = '#ff6b6b'
/** Metres. */
const FACE_ARROW = 1.2
const TURN_STEP = 15 * Math.PI / 180

const built = (id: number, defId: string, position: [number, number, number]): BuiltPart => ({ id, def: PART_CATALOG.get(defId)!, position: new Vector3(...position), rotation: new Quaternion() })

/** The part with its faces in use, as joints.ts wants it. */
function placed(part: BuiltPart, craft: BuiltPart[]): PlacedPart {
  return { ...part, taken: [...(part.joint ? [part.joint.myPoint] : []), ...craft.flatMap(({ joint }) => (joint?.parent === part.id ? [joint.parentPoint] : []))] }
}

export function Workshop({ children }: { children: ReactNode }) {
  const [craft, setCraft] = useState(() => [built(0, 'large-tank', [0, 0, 0])])
  const [held, setHeld] = useState<BuiltPart | null>(null)
  const [handle, setHandle] = useState<Group | null>(null)
  const [mode, setMode] = useState<'translate' | 'rotate'>('translate')
  const [nextId, setNextId] = useState(1)

  const parents = useMemo(() => craft.map((part) => placed(part, craft)), [craft])
  const joint = useMemo(() => (held ? nearestJoint(parents, held) : null), [parents, held])
  const sticks = joint !== null && wouldStick(joint)
  // The first part goes anywhere.
  const canAttach = sticks || craft.length === 0
  // Where it sticks, it is shown in place while the handle stays with the pointer.
  const shown = held && sticks ? { ...held, ...joinedPose(joint, held) } : held

  function take(defId: string) {
    const part = built(nextId, defId, craft.length ? [6, 0, 0] : [0, 0, 0])
    setNextId(nextId + 1)
    if (craft.length) setHeld(part)
    else setCraft([part])
  }

  function follow() {
    if (held && handle) setHeld({ ...held, position: handle.position.clone(), rotation: handle.quaternion.clone() })
  }

  function attach() {
    if (!shown || !canAttach) return
    setCraft([...craft, { ...shown, joint: joint ? { parent: craft[joint.parent].id, parentPoint: joint.parentPoint.id, myPoint: joint.myPoint.id } : undefined }])
    setHeld(null)
  }

  function pickUp(part: BuiltPart) {
    // Only from the outside in, or what hangs on it would float.
    if (held || craft.some((other) => other.joint?.parent === part.id)) return
    setCraft(craft.filter((other) => other !== part))
    setHeld(part)
  }

  const lit = sticks ? STICKS : TILTED
  return (
    <div style={{ position: 'absolute', inset: 0, background: '#15171c', color: '#cfe', fontFamily: 'monospace' }}>
      <Canvas camera={{ position: [8, -30, 6], up: [0, 0, 1], near: 0.1, far: 500, fov: 45 }} gl={makeWebGPURenderer()}>
        <directionalLight position={[5, -5, 4]} intensity={3} />
        <ambientLight intensity={0.15} />
        {craft.map((part) => (
          <group key={part.id} position={part.position} quaternion={part.rotation} onDoubleClick={(event) => { event.stopPropagation(); pickUp(part) }}>
            <Look def={part.def} />
          </group>
        ))}
        {parents.flatMap((parent, index) => facesOf(parent).map((face) => (
          <FaceMarker key={`${craft[index].id}-${face.id}`} face={face} color={joint?.parent === index && joint.parentPoint.id === face.id ? lit : FREE} />
        )))}
        {joint?.parentPoint.id === 'side' && <FaceMarker face={joint.parentPoint} color={lit} />}
        {held && shown && (
          <>
            <group key={held.id} ref={setHandle} position={held.position} quaternion={held.rotation} />
            <group position={shown.position} quaternion={shown.rotation}><Look def={held.def} /></group>
            {facesOf(shown).map((face) => <FaceMarker key={face.id} face={face} color={joint?.myPoint.id === face.id ? lit : FREE} side="left" />)}
            {handle && (
              <TransformControls object={handle} mode={mode} space="world" rotationSnap={TURN_STEP} onObjectChange={follow} onMouseUp={() => { if (mode === 'translate') attach() }} />
            )}
          </>
        )}
        <OrbitControls makeDefault />
      </Canvas>
      <div style={{ position: 'absolute', top: 12, left: 12, right: 12, pointerEvents: 'none' }}>
        <div style={{ pointerEvents: 'auto' }}>{children}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12, pointerEvents: 'auto' }}>
          {held ? (
            <>
              <Button active={mode === 'translate'} onClick={() => setMode('translate')}>Move</Button>
              <Button active={mode === 'rotate'} onClick={() => setMode('rotate')}>Turn</Button>
              <Button disabled={!canAttach} onClick={attach}>Attach</Button>
              <Button onClick={() => setHeld(null)}>Throw away</Button>
            </>
          ) : [...PART_CATALOG.keys()].map((id) => <Button key={id} onClick={() => take(id)}>+ {id}</Button>)}
        </div>
        <div role="status" style={{ marginTop: 10, color: joint ? lit : '#cfe' }}>
          {!held ? 'Add a part, or double-click an outer one to take it off.'
            : !craft.length ? 'Attach it to start again from this part.'
            : !joint ? `Bring one of its markers within ${REACH} m of another, or of a tank's wall.`
              : sticks ? `Sticks to the ${joint.parentPoint.id} of ${craft[joint.parent].def.id}, ${joint.width} m wide.`
                : `Not flat: ${Math.round(joint.tilt * 180 / Math.PI)}° off the ${joint.parentPoint.id} of ${craft[joint.parent].def.id}. Turn it to within ${Math.round(CATCH_TILT * 180 / Math.PI)}°.`}
        </div>
      </div>
    </div>
  )
}

function Look({ def: { modules, meshId, farMeshId, render = { shape: 'cylinder' } } }: { def: PartDefinition }) {
  const fin = modules.find((mod) => mod.kind === 'fin')
  return fin ? (
    <mesh>
      <boxGeometry args={[fin.span, FIN_THICKNESS, fin.chord]} />
      <meshStandardMaterial color={render.color} />
    </mesh>
  ) : <PartModel meshId={meshId} farMeshId={farMeshId} render={render} />
}

/** A named dot on the face, and a line the way it faces. */
function FaceMarker({ face, color, side }: { face: Face; color: string; side?: 'left' | 'right' }) {
  const from = face.position.toArray()
  const to = face.position.clone().addScaledVector(face.normal, FACE_ARROW).toArray()
  return (
    <>
      <WebGPULine points={[from, to]} color={color} lineWidth={4} depthWrite depthTest={false} />
      <DebugMarker position={from} label={face.id} color={color} side={side} />
    </>
  )
}

function Button({ active = false, ...rest }: { active?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      aria-pressed={active}
      style={{ padding: '6px 12px', cursor: 'pointer', fontFamily: 'monospace', border: '1px solid #cfe', opacity: rest.disabled ? 0.4 : 1, background: active ? '#cfe' : '#15171c', color: active ? '#15171c' : '#cfe' }}
      {...rest}
    />
  )
}
