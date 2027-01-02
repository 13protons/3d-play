/** Builds ships from parts: hold one, move and turn it, and let go where its marker lights up. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Canvas } from '@react-three/fiber'
import { OrbitControls, TransformControls } from '@react-three/drei'
import { Box3, Quaternion, Vector3, type Group } from 'three'
import { flyShipPath } from '../appRoutes'
import { PART_CATALOG } from '../data/partCatalog'
import type { Ship } from '../data/ship'
import { addPartEnvMap } from '../render/partEnvMap'
import { DebugMarker } from '../render/DebugMarker'
import { PartModel } from '../render/PartModel'
import { FIN_THICKNESS } from '../render/partMesh'
import { WebGPULine } from '../render/WebGPULine'
import { makeWebGPURenderer } from '../render/webgpuRenderer'
import { CATCH_TILT, REACH, facesOf, joinedPose, nearestJoint, wouldStick, type Face, type PlacedPart } from '../sim/vehicle/joints'
import type { PartDefinition } from '../sim/vehicle/parts'
import { BUILT_IN_SHIPS, deleteShip, loadBuiltInShip, loadShip, savedShips, saveShip, shipId } from '../state/shipStorage'
import { craftOf, shipOf, type BuiltPart } from './craft'

const FREE = '#5ecbff'
const STICKS = '#7dff7a'
const TILTED = '#ff6b6b'
/** Metres. */
const FACE_ARROW = 1.2
const TURN_STEP = 15 * Math.PI / 180

const built = (id: string, defId: string, position: [number, number, number]): BuiltPart => ({ id, def: PART_CATALOG.get(defId)!, position: new Vector3(...position), rotation: new Quaternion() })

/** The part with its faces in use, as joints.ts wants it. */
function placed(part: BuiltPart, craft: BuiltPart[]): PlacedPart {
  return { ...part, taken: [...(part.joint ? [part.joint.myPoint] : []), ...craft.flatMap(({ joint }) => (joint?.parent === part.id ? [joint.parentPoint] : []))] }
}

const said = (error: unknown) => error instanceof Error ? error.message : String(error)

/** A name no part of the craft has. */
function freeId(defId: string, craft: BuiltPart[]): string {
  let n = 1
  while (craft.some(({ id }) => id === `${defId}-${n}`)) n++
  return `${defId}-${n}`
}

/** What the address names: the player's own ship, one that comes with the game, or a tank to start from. */
function useFirstShip(onShip: (ship: Ship) => void, onError: (message: string) => void) {
  const [search] = useSearchParams()
  useEffect(() => {
    const id = search.get('ship')
    if (!id) return
    try {
      const ship = loadShip(id)
      if (ship) onShip(ship)
      else onError(`There is no saved ship "${id}".`)
    } catch (error) {
      onError(said(error))
    }
    // Only as the page opens; after that the player chooses.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}

export function Workshop({ children }: { children: ReactNode }) {
  const [craft, setCraft] = useState(() => [built('large-tank-1', 'large-tank', [0, 0, 0])])
  const [held, setHeld] = useState<BuiltPart | null>(null)
  const [handle, setHandle] = useState<Group | null>(null)
  const [mode, setMode] = useState<'translate' | 'rotate'>('translate')
  const [name, setName] = useState('')
  /** The craft as last saved or opened. */
  const [kept, setKept] = useState<BuiltPart[]>(craft)
  /** The saved ship this one came from, which saving may replace. */
  const [from, setFrom] = useState<string | null>(null)
  /** What the camera looks at: the middle of the ship as it was opened. */
  const [middle, setMiddle] = useState<[number, number, number]>([0, 0, 0])
  const [loading, setLoading] = useState(false)
  const [news, setNews] = useState('')
  const [, setSearch] = useSearchParams()
  const navigate = useNavigate()

  function show(ship: Ship) {
    const parts = craftOf(ship)
    setCraft(parts)
    setKept(parts)
    setMiddle(new Box3().setFromPoints(parts.map(({ position }) => position)).getCenter(new Vector3()).toArray())
    setHeld(null)
    setName(ship.name)
    setNews('')
  }
  useFirstShip((ship) => { show(ship); setFrom(shipId(ship.name)) }, setNews)

  async function open(choice: string) {
    if ((held || craft !== kept) && !window.confirm('Leave the ship you are building? What you have not saved will be lost.')) return
    const [whose, id] = choice.split(':')
    setSearch({ part: 'workshop', ...(whose === 'mine' && { ship: id }) }, { replace: true })
    setLoading(true)
    try {
      const ship = whose === 'mine' ? loadShip(id) : await loadBuiltInShip(id)
      if (!ship) throw new Error('That ship is no longer there.')
      show(ship)
      setFrom(whose === 'mine' ? id : null)
    } catch (error) {
      setNews(said(error))
    }
    setLoading(false)
  }

  /** Where it was saved, or null if it was not. */
  function save(): string | null {
    const id = shipId(name)
    if (!id) {
      setNews('Give the ship a name first.')
      return null
    }
    try {
      if (id !== from && loadShip(id) && !window.confirm(`You already have a ship called "${name.trim()}". Replace it?`)) return null
      saveShip(shipOf(name.trim(), craft))
    } catch (error) {
      setNews(`Not saved: ${said(error)}`)
      return null
    }
    setKept(craft)
    setFrom(id)
    setNews(`Saved "${name.trim()}" in this browser.`)
    setSearch({ part: 'workshop', ship: id }, { replace: true })
    return id
  }

  function fly() {
    if (!craft.some(({ def }) => def.crew)) {
      setNews('It needs a crew pod or a capsule to fly.')
      return
    }
    const id = save()
    if (id) navigate(flyShipPath(id))
  }

  function remove() {
    if (!from || !window.confirm(`Delete the saved ship "${from}"? This cannot be undone.`)) return
    try {
      deleteShip(from)
      setFrom(null)
      // What is on screen is now the only copy.
      setKept([])
      setNews('Deleted. The ship is still here until you leave.')
      setSearch({ part: 'workshop' }, { replace: true })
    } catch (error) {
      setNews(said(error))
    }
  }

  const parents = useMemo(() => craft.map((part) => placed(part, craft)), [craft])
  const joint = useMemo(() => (held ? nearestJoint(parents, held) : null), [parents, held])
  const sticks = joint !== null && wouldStick(joint)
  // The first part goes anywhere.
  const canAttach = sticks || craft.length === 0
  // Where it sticks, it is shown in place while the handle stays with the pointer.
  const shown = held && sticks ? { ...held, ...joinedPose(joint, held) } : held

  function take(defId: string) {
    const part = built(freeId(defId, craft), defId, craft.length ? [6, 0, 0] : [0, 0, 0])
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

  // A few short names, read again whenever something is saved or deleted.
  const mine = useMemo(() => {
    try {
      return Object.entries(savedShips())
    } catch {
      return []
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [news, from])

  const lit = sticks ? STICKS : TILTED
  return (
    <div inert={loading} style={{ position: 'absolute', inset: 0, background: '#15171c', color: '#cfe', fontFamily: 'monospace' }}>
      <Canvas camera={{ position: [10, -45, 6], up: [0, 0, 1], near: 0.1, far: 500, fov: 45 }} gl={makeWebGPURenderer()} onCreated={addPartEnvMap}>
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
        <OrbitControls makeDefault target={middle} />
      </Canvas>
      <div style={{ position: 'absolute', top: 12, left: 12, right: 12, pointerEvents: 'none' }}>
        <div style={{ pointerEvents: 'auto' }}>{children}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12, pointerEvents: 'auto' }}>
          <input aria-label="Ship name" placeholder="Ship name" maxLength={40} value={name} onChange={(event) => setName(event.target.value)} style={field} />
          <Button disabled={!!held || !craft.length} onClick={save}>Save</Button>
          <Button disabled={!!held || !craft.length} onClick={fly}>Fly</Button>
          <select aria-label="Open a ship" value="" onChange={(event) => void open(event.target.value)} style={field}>
            <option value="" disabled>Open a ship</option>
            {mine.length > 0 && <optgroup label="Yours">{mine.map(([id, ship]) => <option key={id} value={`mine:${id}`}>{ship.name}</option>)}</optgroup>}
            <optgroup label="Built in">{BUILT_IN_SHIPS.map((id) => <option key={id} value={`game:${id}`}>{id}</option>)}</optgroup>
          </select>
          {from && <Button onClick={remove}>Delete</Button>}
          <span role="status" style={{ alignSelf: 'center' }}>{news}</span>
        </div>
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

// At least 16 px, or an iPhone zooms in on it.
const field = { padding: '5px 10px', fontFamily: 'monospace', fontSize: 16, border: '1px solid #cfe', background: '#15171c', color: '#cfe' }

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
