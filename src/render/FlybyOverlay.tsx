import { useMemo, useRef } from 'react'
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import type { Group } from 'three'
import { useCameraStore } from '../state/camera'
import { useFlybyStore } from '../state/flyby'
import { placeManeuverNode } from '../state/maneuverActions'
import { useModeStore } from '../state/mode'
import { useTrajectoriesStore, type BodyMeta } from '../state/trajectories'
import { evaluateCurve } from '../sim/curves'
import type { Encounter, Flyby } from '../sim/orbital/encounter'
import { orbitAhead } from '../sim/orbital/vehiclePrediction'
import type { Vec3 } from '../sim/maneuverNode'
import { spriteWorldSize } from './lod'
import { WaypointMarker, type WaypointKind } from './WaypointMarker'
import { WebGPULine } from './WebGPULine'

const MARKER_SIZE_PX = 20
const RING_SEGMENTS = 128
const COLORS = {
  // Green like any current orbit, then blue once another body has changed it.
  coasting: { before: '#28f0a0', after: '#4fc3ff' },
  planned: { before: '#e0b300', after: '#a8662a' },
}
const IMPACT_COLOR = '#ff5a4f'

/**
 * The craft's path when it leads into another body's sphere of influence, drawn
 * around the body it orbits now. On the way there: the path out, the bend, and
 * the orbit that follows. Once inside: the sphere's edge, closest point and exit.
 */
export function FlybyOverlay({ vehicleId, source }: { vehicleId: string; source: 'coasting' | 'planned' }) {
  const groupRef = useRef<Group>(null)
  const markersRef = useRef<Group>(null)
  const encounter = useFlybyStore((s) => s[source])
  const flyby = encounter?.flyby
  const parent = useTrajectoriesStore((s) => (flyby ? s.bodies[flyby.parentId] : undefined))
  const viewport = useThree((s) => s.size)
  const drawing = useMemo(() => (encounter?.flyby && parent ? draw(encounter, encounter.flyby, parent) : null), [encounter, parent])

  useFrame(({ camera }) => {
    const group = groupRef.current
    if (!group) return
    const { curves, getSimTime } = useTrajectoriesStore.getState()
    const curve = flyby && curves[flyby.parentId]
    group.visible = Boolean(curve) && useModeStore.getState().activeView === 'orbital'
    if (!group.visible || !curve) return

    const t = getSimTime()
    const position = evaluateCurve(curve, t)
    const followCurve = curves[useCameraStore.getState().followTargetId]
    const origin = followCurve ? evaluateCurve(followCurve, t) : [0, 0, 0]
    group.position.set(position[0] - origin[0], position[1] - origin[1], position[2] - origin[2])

    const fov = 'fov' in camera ? (camera.fov * Math.PI) / 180 : Math.PI / 3
    const pixelsPerRadian = viewport.height / (2 * Math.tan(fov / 2))
    for (const marker of markersRef.current?.children ?? []) {
      const distance = Math.hypot(
        camera.position.x - group.position.x - marker.position.x,
        camera.position.y - group.position.y - marker.position.y,
        camera.position.z - group.position.z - marker.position.z,
      )
      const size = spriteWorldSize(MARKER_SIZE_PX, distance, pixelsPerRadian)
      marker.scale.set(size, size, 1)
    }
  })

  if (!encounter || !drawing) return null
  const colors = COLORS[source]
  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    const group = groupRef.current
    if (!group?.visible) return
    event.stopPropagation()
    const point = group.worldToLocal(event.point.clone())
    placeManeuverNode(vehicleId, { kind: 'point', pointParentRelative: [point.x, point.y, point.z] })
  }
  return (
    <group ref={groupRef} visible={false}>
      {drawing.ring && <WebGPULine points={drawing.ring} color="#34495e" lineWidth={1.5} />}
      {drawing.before.length > 1 && (
        <group onClick={source === 'coasting' ? handleClick : undefined}>
          <WebGPULine points={drawing.before} color={colors.before} lineWidth={3} />
        </group>
      )}
      {drawing.bend.length > 1 && <WebGPULine points={drawing.bend} color={encounter.altitude <= 0 ? IMPACT_COLOR : colors.after} lineWidth={3} />}
      {drawing.next.length > 1 && <WebGPULine points={drawing.next} color={colors.after} lineWidth={1.5} />}
      <group ref={markersRef}>
        {drawing.markers.map(({ kind, position }) => <WaypointMarker key={kind} kind={kind} position={position} />)}
      </group>
    </group>
  )
}

interface Drawing {
  ring: Vec3[] | null
  before: Vec3[]
  bend: Vec3[]
  /** The orbit that follows. */
  next: Vec3[]
  markers: { kind: WaypointKind; position: Vec3 }[]
}

function draw(encounter: Encounter, flyby: Flyby, parent: BodyMeta): Drawing {
  const { points, entry, closest, meeting, after, exitSeconds } = flyby
  const end = points[points.length - 1]
  const impact = encounter.altitude <= 0
  const markers: Drawing['markers'] = impact ? [{ kind: 'impact', position: end }] : []
  if (encounter.bodyId === flyby.parentId) {
    // At 0 the craft is already past its closest point and on the way out.
    if (!impact && encounter.seconds > 0) markers.push({ kind: 'periapsis', position: closest.position })
    if (exitSeconds !== null) markers.push({ kind: 'exit', position: end })
    return { ring: parent.soiRadius ? circleThrough(closest, parent.soiRadius) : null, before: [], bend: points, next: [], markers }
  }
  if (!impact) markers.push({ kind: 'meeting', position: meeting })
  return {
    ring: null,
    before: points.slice(0, entry + 1),
    bend: points.slice(entry),
    // shortcut: only the parent's gravity counts from here, so a second pass isn't shown; integrate on if that matters.
    next: after ? [end, ...orbitAhead(after, parent)] : [],
    markers,
  }
}

/** A circle of `radius` around the body, in the plane of the pass. */
function circleThrough({ position: p, velocity: v }: { position: Vec3; velocity: Vec3 }, radius: number): Vec3[] {
  const r = Math.hypot(...p)
  const x: Vec3 = [p[0] / r, p[1] / r, p[2] / r]
  const along = v[0] * x[0] + v[1] * x[1] + v[2] * x[2]
  const across: Vec3 = [v[0] - along * x[0], v[1] - along * x[1], v[2] - along * x[2]]
  const speed = Math.hypot(...across) || 1
  return Array.from({ length: RING_SEGMENTS + 1 }, (_, i) => {
    const angle = (i / RING_SEGMENTS) * 2 * Math.PI
    const [c, s] = [radius * Math.cos(angle), (radius * Math.sin(angle)) / speed]
    return [c * x[0] + s * across[0], c * x[1] + s * across[1], c * x[2] + s * across[2]]
  })
}
