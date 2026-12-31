import { useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import { Matrix4, Vector3 } from 'three'
import type { Group } from 'three'
import { evaluateCurve } from '../sim/curves'
import { fromBodyFixed } from '../sim/terrain/bodyFrame'
import type { PlacedModel } from '../sim/terrain/messages'
import { modelsOn } from '../state/terrain'
import { useTrajectoriesStore } from '../state/trajectories'
import type { BodyMeta } from '../state/trajectories'
import { LaunchPad } from './LaunchPad'

const MODELS = { launchPad: LaunchPad }

const basis = new Matrix4()
const south = new Vector3()
const east = new Vector3()

/** The models that the terrain server has placed on a body, where it says. The scene's origin is the craft. */
export function PlacedModels({ body, vehicleId }: { body: BodyMeta; vehicleId: string }) {
  const [models, setModels] = useState<PlacedModel[]>()
  useFrame(() => setModels(modelsOn(body.id)))
  return models?.map((placed, i) => <Placed key={i} placed={placed} body={body} vehicleId={vehicleId} />)
}

function Placed({ placed, body, vehicleId }: { placed: PlacedModel; body: BodyMeta; vehicleId: string }) {
  const groupRef = useRef<Group>(null)
  const up = useMemo(() => new Vector3(), [])
  const Model = MODELS[placed.model]

  useFrame(() => {
    const group = groupRef.current
    const { curves, getSimTime } = useTrajectoriesStore.getState()
    if (!group || !curves[body.id] || !curves[vehicleId]) return
    const time = getSimTime()
    const [bodyAt, craftAt] = [curves[body.id], curves[vehicleId]].map((curve) => evaluateCurve(curve, time))
    const position = fromBodyFixed(placed.position, body, time)
    up.set(...position).normalize()
    south.set(...fromBodyFixed(placed.north, body, time)).negate()
    group.quaternion.setFromRotationMatrix(basis.makeBasis(east.crossVectors(up, south), up, south))
    group.position.set(...position.map((value, i) => bodyAt[i] - craftAt[i] + value) as [number, number, number])
  })

  return <group ref={groupRef}><Model body={body} up={up} /></group>
}
