import { useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import { Matrix4, Quaternion, Vector3 } from 'three'
import type { Group } from 'three'
import type { PlacedModel } from '../sim/terrain/messages'
import { modelsOn } from '../state/terrain'
import type { BodyMeta } from '../state/trajectories'
import { DistanceLabel } from './DistanceLabel'
import { LaunchPad } from './LaunchPad'

const MODELS = { launchPad: { Model: LaunchPad, name: 'Launch pad', height: 15 } }

/**
 * The models that the terrain server has placed on a body, where it says. Goes inside the group that turns with the
 * body: placed by itself, at a time read a millisecond later, a model would sink into the ground as the craft climbs.
 */
export function PlacedModels({ body }: { body: BodyMeta }) {
  const [models, setModels] = useState<PlacedModel[]>()
  useFrame(() => setModels(modelsOn(body.id)))
  return models?.map((placed, i) => <Placed key={i} placed={placed} body={body} />)
}

function Placed({ placed, body }: { placed: PlacedModel; body: BodyMeta }) {
  const groupRef = useRef<Group>(null)
  const up = useMemo(() => new Vector3(), [])
  const turn = useMemo(() => {
    const way = new Vector3(...placed.position).normalize()
    const south = new Vector3(...placed.north).negate()
    return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(way.clone().cross(south), way, south))
  }, [placed])
  const { Model, name, height } = MODELS[placed.model]

  useFrame(() => {
    if (groupRef.current) up.setFromMatrixColumn(groupRef.current.matrixWorld, 1).normalize()
  })

  return <group ref={groupRef} position={placed.position} quaternion={turn}><Model body={body} up={up} /><DistanceLabel name={name} height={height} textAt="above" /></group>
}
