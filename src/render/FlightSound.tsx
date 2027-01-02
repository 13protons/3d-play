import { useEffect } from 'react'
import { useThree } from '@react-three/fiber'
import { Quaternion, Vector3 } from 'three'
import { crash, decouple, type SoundPart } from '../audio/breakup'
import { airRush, servoSpeeds, sideStrain, type ServoAngles } from '../audio/hearing'
import type { Vec3 } from '../audio/mixer'
import type { PartInstance } from '../sim/types'
import { resolvePartTransforms } from '../sim/vehicle/aggregation'
import { MusicDirector } from '../audio/flightMusic'
import { audio } from '../audio/service'
import { flightMoment } from '../state/flightMoment'
import { useTrajectoriesStore, type VehicleControlMeta } from '../state/trajectories'
import { useVehicleStore, type VehicleModel } from '../state/vehicle'

/** A craft without parts is heard as one point. */
const ONE_BODY: SoundPart[] = [{ id: 'body', at: [0, 0, 0], mass: 1000, thrust: 1, drag: 1, radius: 1 }]

/** How hard the air, by the forces measured from the craft's shape, pushes across its nose. */
function strainOn({ aeroForceWorld, mass }: VehicleControlMeta, turn: Quaternion) {
  if (!aeroForceWorld || !mass) return 0
  const nose = new Vector3(0, 0, 1).applyQuaternion(turn)
  return sideStrain(new Vector3(...aeroForceWorld).projectOnPlane(nose).length(), mass)
}

const servoAngles = ({ finAngles = [], gimbalAngles = [] }: VehicleControlMeta): ServoAngles => [...finAngles, ...gimbalAngles.map(([id, [x, y]]) => [id, x, y] as const)]

/** The parts still on the craft, placed from its centre of mass. */
function soundParts(model: VehicleModel | undefined, controls: VehicleControlMeta): SoundPart[] {
  if (!model?.parts) return ONE_BODY
  const defs = new Map(model.partDefs)
  const transforms = resolvePartTransforms(model.parts)
  const [cx, cy, cz] = controls.centerOfMass ?? [0, 0, 0]
  return model.parts.flatMap((part) => {
    const def = defs.get(part.defId)
    const transform = transforms.get(part.instanceId)
    if (!part.active || !def || !transform) return []
    const [x, y, z] = transform.position
    const at: Vec3 = [x - cx, y - cy, z - cz]
    const servo = def.modules.some((m) => m.kind === 'fin' && m.steerRange) ? 'servo-fin' : def.modules.some((m) => m.kind === 'engine' && m.gimbalRange) ? 'servo-engine' : undefined
    const thrust = (part.lights ?? part.stage) <= (controls.currentStage ?? 0) ? def.modules.reduce((sum, m) => sum + (m.kind === 'engine' ? m.maxThrust : 0), 0) : 0
    return [{ id: part.instanceId, at, mass: def.dryMass, thrust, drag: def.dragArea ?? 0, radius: def.render?.radius ?? 1, parent: part.parentInstanceId ?? undefined, servo }]
  })
}

/** Plays the craft's sounds, heard from the vehicle view's camera. Lives inside that canvas. */
export function FlightSound({ paused }: { paused: boolean }) {
  const camera = useThree((s) => s.camera)

  useEffect(() => {
    const { music } = audio()
    const craft = audio().craft()
    const director = new MusicDirector()
    music.onEnded = () => director.ended()
    let heardAt = audio().time

    let before: VehicleControlMeta | undefined
    let knownParts: PartInstance[] | undefined
    let sounding: SoundPart[] = []
    let last = performance.now()
    let turning = new Map<string, number>()
    let readAt = last
    const forward = new Vector3()
    const up = new Vector3()
    const turn = new Quaternion()
    // Its own loop, as the canvas stops drawing in the orbital view and the engine doesn't.
    let request = requestAnimationFrame(function loop(now) {
      request = requestAnimationFrame(loop)
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      // By the audio clock, which stands still while the game is paused.
      const heard = audio().time - heardAt
      heardAt += heard
      const moment = flightMoment()
      if (moment && heard > 0) {
        const { stop, start } = director.step(moment, heard)
        if (stop !== undefined) music.stop(stop)
        if (start) music.play(start.file, start.fadeIn)
      }

      const store = useTrajectoriesStore.getState()
      const vehicle = store.vehicles[store.playerVehicleId]
      const controls = vehicle && store.vehicleControls[vehicle.id]
      if (!controls) return

      // The craft sits at the origin of this view, in metres.
      const ears = camera.position.toArray()
      camera.getWorldDirection(forward)
      up.set(0, 1, 0).applyQuaternion(camera.quaternion)
      audio().listen(ears, forward.toArray(), up.toArray())
      turn.set(...controls.orientation)

      const model = useVehicleStore.getState().models[vehicle.id]
      if (!before || model?.parts !== knownParts || before.currentStage !== controls.currentStage) {
        const left = soundParts(model, controls)
        const staying = new Set(left.map((part) => part.id))
        if (before) craft.strike(decouple(sounding, new Set(sounding.map((part) => part.id).filter((id) => !staying.has(id)))))
        craft.setParts(left)
        sounding = left
        knownParts = model?.parts
      }
      if (before && controls !== before) {
        turning = servoSpeeds(servoAngles(before), servoAngles(controls), (now - readAt) / 1000)
        readAt = now
      }
      // Any faster, and minutes pass in a moment.
      const steady = store.warpRate === 1
      // An empty tank is silent whatever the throttle says.
      const burning = steady && controls.surfaceState !== 'crashed' && controls.currentThrust !== 0
      const power = burning ? controls.throttle : 0
      audio().blend(power)
      craft.update(
        {
          power,
          air: controls.pressureRatio ?? 0,
          rush: steady ? airRush(controls.dynamicPressure ?? 0) : 0,
          carried: true,
          mach: controls.mach,
          heading: controls.airDirection,
          strain: strainOn(controls, turn),
          turning: steady ? turning : undefined,
        },
        { centre: [0, 0, 0], turn, ears },
        dt,
      )
      if (before?.surfaceState === 'flying') {
        // The view stands upright near the ground; the craft may not.
        const upright = camera.up.clone().applyQuaternion(turn.clone().invert()).toArray()
        if (controls.surfaceState === 'crashed') craft.strike(crash(sounding, upright))
        // The ground may hold it while its engine still runs.
        if (!before.heldUp && (controls.heldUp || controls.surfaceState === 'landed')) craft.strike([{ file: 'touchdown', at: [0, 0, 0], after: 0, rate: 1, volume: 1 }])
      }
      before = controls
    })

    return () => {
      cancelAnimationFrame(request)
      craft.remove()
      music.onEnded = null
      music.stop(0.5)
    }
  }, [camera])

  useEffect(() => {
    audio().setPaused(paused)
    return () => audio().setPaused(false)
  }, [paused])

  return null
}
