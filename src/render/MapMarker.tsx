/** Round markers on the map for what is too small to see there: craft, what they dropped, and launch pads. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { CanvasTexture, SpriteMaterial, type Sprite } from 'three'
import { fromBodyFixed } from '../sim/terrain/bodyFrame'
import type { PlacedModel } from '../sim/terrain/messages'
import { evaluateCurve } from '../sim/curves'
import { vec3Add, type Vec3 } from '../sim/vehicle/mat3'
import { useCameraStore } from '../state/camera'
import { useModeStore } from '../state/mode'
import { modelsOn } from '../state/terrain'
import { useTrajectoriesStore, type BodyMeta } from '../state/trajectories'
import { projectedRadiusPx, spriteWorldSize } from './lod'

/** Icons are drawn in a square from -1 to 1, with y down. Later kinds are drawn over earlier ones. */
const KINDS = {
  pad: { size: 16, fill: 'rgba(200,215,235,0.85)', outline: '#3a4656', icon: 'M-.9 .75V.45H.9V.75ZM-.55 .45V-.9H-.25V-.6H.2V-.4H-.25V.45Z' },
  debris: { size: 14, fill: 'rgba(170,175,180,0.85)', outline: '#40464c', icon: 'M-.75 .25L.25 -.75L.75 -.25L-.25 .75Z' },
  craft: { size: 20, fill: 'rgba(0,255,136,0.9)', outline: '#0b5a36', icon: 'M0 -1C.35 -.65 .4 -.3 .4 .1L.75 .6V.85L.3 .6H-.3L-.75 .85V.6L-.4 .1C-.4 -.3 -.35 -.65 0 -1Z' },
}
type Kind = keyof typeof KINDS

/** The marker is drawn nearer than its place by this share of the distance, at most so many metres: out of the ground, which `heightStretch` raises. */
const NEARER = 0.1
const MOST_NEARER = 300_000

function makeTexture({ fill, outline, icon }: typeof KINDS[Kind]): CanvasTexture {
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = fill
    ctx.strokeStyle = outline
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, size * 0.42, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.translate(size / 2, size / 2)
    ctx.scale(size * 0.27, size * 0.27)
    ctx.fillStyle = '#000'
    ctx.fill(new Path2D(icon))
  }
  return new CanvasTexture(canvas)
}

/** Pixels. A body drawn smaller would be hidden by what is marked on it. */
const LEAST_BODY_RADIUS = 24

/** `placeAt` gives the marker's place at a time, in the frame of the curves, or nothing while it is not known. `bodyRadius` is that of the body it stands on. */
function MapMarker({ kind, placeAt, bodyRadius = Infinity }: { kind: Kind; placeAt: (time: number) => Vec3 | undefined; bodyRadius?: number }) {
  const markerRef = useRef<Sprite>(null)
  const viewport = useThree((s) => s.size)
  const material = useMemo(() => new SpriteMaterial({ map: makeTexture(KINDS[kind]), transparent: true, depthWrite: false }), [kind])
  // R3F doesn't own a material passed as a prop.
  useEffect(() => () => {
    material.map?.dispose()
    material.dispose()
  }, [material])

  useFrame(({ camera }) => {
    if (useModeStore.getState().activeView !== 'orbital') return
    const marker = markerRef.current
    if (!marker) return
    const store = useTrajectoriesStore.getState()
    const t = store.getSimTime()
    const place = placeAt(t)
    marker.visible = !!place
    if (!place) return
    const targetCurve = store.curves[useCameraStore.getState().followTargetId]
    const [x, y, z] = targetCurve ? evaluateCurve(targetCurve, t) : [0, 0, 0]
    marker.position.set(place[0] - x, place[1] - y, place[2] - z)

    const fov = 'fov' in camera ? (camera.fov * Math.PI) / 180 : Math.PI / 3
    const distance = camera.position.distanceTo(marker.position)
    const pixelsPerRadian = viewport.height / (2 * Math.tan(fov / 2))
    marker.visible = projectedRadiusPx(bodyRadius, distance, pixelsPerRadian) > LEAST_BODY_RADIUS
    const nearer = Math.min(NEARER, MOST_NEARER / distance)
    marker.position.lerp(camera.position, nearer)
    marker.scale.setScalar(spriteWorldSize(KINDS[kind].size, distance, pixelsPerRadian) * (1 - nearer))
  })

  return <sprite ref={markerRef} material={material} renderOrder={1 + Object.keys(KINDS).indexOf(kind)} visible={false} />
}

const onCurve = (id: string) => (time: number) => {
  const curve = useTrajectoriesStore.getState().curves[id]
  return curve && evaluateCurve(curve, time)
}

export function MapMarkers() {
  const vehicles = useTrajectoriesStore((s) => s.vehicles)
  const debris = useTrajectoriesStore((s) => s.debris)
  const bodies = useTrajectoriesStore((s) => s.bodies)
  return (
    <>
      {Object.values(bodies).filter((body) => body.hasTerrain).map((body) => <PadMarkers key={body.id} body={body} />)}
      {debris.map((id) => <MapMarker key={id} kind="debris" placeAt={onCurve(id)} />)}
      {Object.keys(vehicles).map((id) => <MapMarker key={id} kind="craft" placeAt={onCurve(id)} />)}
    </>
  )
}

function PadMarkers({ body }: { body: BodyMeta }) {
  const [models, setModels] = useState<PlacedModel[]>()
  useFrame(() => setModels(modelsOn(body.id)))
  return models?.map(({ position }, i) => (
    <MapMarker key={i} kind="pad" bodyRadius={body.radius} placeAt={(time) => {
      const center = onCurve(body.id)(time)
      return center && vec3Add(center, fromBodyFixed(position, body, time))
    }} />
  ))
}
