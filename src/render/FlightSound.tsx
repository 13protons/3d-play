import { useEffect, useRef } from 'react'
import { useThree } from '@react-three/fiber'
import { Quaternion, Vector3 } from 'three'
import { crash, decouple, type SoundPart } from '../audio/breakup'
import { CraftSound } from '../audio/craftSound'
import { airRush, servoSpeeds, sideStrain, type ServoAngles } from '../audio/hearing'
import { Mixer, type Vec3 } from '../audio/mixer'
import type { PartInstance } from '../sim/types'
import { resolvePartTransforms } from '../sim/vehicle/aggregation'
import { useSoundStore } from '../state/sound'
import { useTrajectoriesStore, type VehicleControlMeta } from '../state/trajectories'
import { useVehicleStore, type VehicleModel } from '../state/vehicle'

/** Faster than this, minutes pass in a moment and steady sounds make no sense. */
const FASTEST_HEARD_WARP = 4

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
    const thrust = part.stage === controls.currentStage ? def.modules.reduce((sum, m) => sum + (m.kind === 'engine' ? m.maxThrust : 0), 0) : 0
    return [{ id: part.instanceId, at, mass: def.dryMass, thrust, drag: def.dragArea ?? 0, radius: def.render?.radius ?? 1, parent: part.parentInstanceId ?? undefined, servo }]
  })
}

/** Plays the craft's sounds, heard from the vehicle view's camera. Lives inside that canvas. */
export function FlightSound({ paused }: { paused: boolean }) {
  const camera = useThree((s) => s.camera)
  const mixerRef = useRef<Mixer | null>(null)
  const volume = useSoundStore((s) => s.volume)

  useEffect(() => {
    const mixer = new Mixer()
    mixerRef.current = mixer
    // Room for music beside a full roar.
    mixer.effects.gain.value = 0.8
    let craft: CraftSound | undefined
    let closed = false
    CraftSound.load(mixer).then(
      (loaded) => (craft = loaded),
      (error) => {
        if (!closed) console.error('Flight sounds did not load', error)
      },
    )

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
      const store = useTrajectoriesStore.getState()
      const vehicle = Object.values(store.vehicles)[0]
      const controls = vehicle && store.vehicleControls[vehicle.id]
      if (!craft || !controls) return

      // The craft sits at the origin of this view, in metres.
      const ears = camera.position.toArray()
      camera.getWorldDirection(forward)
      up.set(0, 1, 0).applyQuaternion(camera.quaternion)
      mixer.listen(ears, forward.toArray(), up.toArray())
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
      const steady = store.warpRate <= FASTEST_HEARD_WARP
      // An empty tank is silent whatever the throttle says.
      const burning = steady && controls.surfaceState !== 'crashed' && controls.currentThrust !== 0
      craft.update(
        {
          power: burning ? controls.throttle : 0,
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
        if (controls.surfaceState === 'landed') craft.strike([{ file: 'touchdown', at: [0, 0, 0], after: 0, rate: 1, volume: 1 }])
      }
      before = controls
    })

    // Browsers keep a page silent until the player does something.
    const wake = () => {
      if (!pausedRef.current) void mixer.context.resume()
    }
    window.addEventListener('pointerdown', wake)
    window.addEventListener('keydown', wake)
    return () => {
      closed = true
      cancelAnimationFrame(request)
      window.removeEventListener('pointerdown', wake)
      window.removeEventListener('keydown', wake)
      mixerRef.current = null
      void mixer.context.close()
    }
  }, [camera])

  const pausedRef = useRef(paused)
  useEffect(() => {
    pausedRef.current = paused
    const context = mixerRef.current?.context
    if (paused) void context?.suspend()
    else void context?.resume()
  }, [paused])

  useEffect(() => {
    const mixer = mixerRef.current
    if (mixer) mixer.glide(mixer.output.gain, volume)
  }, [volume])

  return null
}
