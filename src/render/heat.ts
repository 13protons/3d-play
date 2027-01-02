/** How hot engine bells and the craft's skin are, and the glow that comes from it. For the eye only: nothing breaks. */
import { Vector3 } from 'three'
import type { Object3D } from 'three'
import type { Node } from 'three/webgpu'
import { SPEED_OF_SOUND } from '../sim/vehicle/aero'
import type { VehicleControlMeta } from '../state/trajectories'
import { normalWorld, positionLocal, uniform, vec3 } from 'three/tsl'

/** What one part's shader needs to know, as `userData.heat` of its meshes. Temperatures are in kelvin. */
export interface Heat {
  bell: number
  /** Where the bell's mouth is along the part, and how wide, in metres. */
  exitZ: number
  exitRadius: number
  /** Shared by all parts of a craft. `into`: the way it moves through the air. */
  skin: { hottest: number; into: Vector3 }
}

const COLD = 290
/** A bell at full throttle. Real ones are cooled better than this. */
const BELL = 1450
/** Seconds to get most of the way to a new temperature. */
const [WARM_UP, COOL_DOWN] = [5, 14]

export const bellAim = (throttle: number) => (throttle > 0 ? COLD + (BELL - COLD) * throttle ** 0.3 : COLD)

/**
 * Where the air hits it head on, a skin glows away as much heat as it takes in (Sutton-Graves for a nose of 1 m
 * radius). `pressure`: of the oncoming air, Pa.
 */
export function skinAim(pressure = 0, mach = 0): number {
  const watts = 1.83e-4 * Math.sqrt(2 * pressure) * (mach * SPEED_OF_SOUND) ** 2
  return Math.max(COLD, (watts / (0.9 * 5.67e-8)) ** 0.25)
}

/** `now` after `seconds` of going towards `aim`. */
export const warmed = (now: number, aim: number, seconds: number) => aim + (now - aim) * Math.exp(-Math.max(0, seconds) / (aim > now ? WARM_UP : COOL_DOWN))

/** The heat of one craft. `from`: that of the craft it fell off, whose heat its parts keep. */
export function craftHeat(from?: CraftHeat) {
  const skin = { hottest: from?.skin.hottest ?? COLD, into: from?.skin.into.clone() ?? new Vector3() }
  const parts = new Map<string, Heat>()
  let last: number | null = null
  return {
    skin,
    /** The same one for a part for as long as the craft is there, also when others are dropped. */
    of(part: string, nozzle = { exitZ: 0, exitRadius: 1 }): Heat {
      let heat = parts.get(part)
      if (!heat) parts.set(part, (heat = { bell: from?.of(part).bell ?? COLD, ...nozzle, skin }))
      return heat
    },
    /** `throttles`: of the engines that burn, by part. */
    update(time: number, { dynamicPressure, mach, airDirection }: Pick<VehicleControlMeta, 'dynamicPressure' | 'mach' | 'airDirection'>, throttles: Map<string, number>): void {
      const seconds = time - (last ?? time)
      last = time
      // The scene was started again. The clock also steps back a little when the game is paused.
      if (seconds < 0 && time < 1) for (const heat of [...parts.values()]) [heat.bell, skin.hottest] = [COLD, COLD]
      skin.hottest = warmed(skin.hottest, skinAim(dynamicPressure, mach), seconds)
      if (airDirection) skin.into.set(...airDirection)
      for (const [part, heat] of parts) heat.bell = warmed(heat.bell, bellAim(throttles.get(part) ?? 0), seconds)
    },
  }
}

export interface CraftHeat {
  skin: Heat['skin']
  of(part: string, nozzle?: Pick<Heat, 'exitZ' | 'exitRadius'>): Heat
}

/** The player's, which dropped stages take theirs from. */
export const playerHeat: { current?: CraftHeat } = {}

const NOWHERE = new Vector3()
const heatOf = ({ object }: { object?: Object3D | null }) => object?.userData.heat as Heat | undefined
const bell = uniform(COLD).onObjectUpdate((frame) => heatOf(frame)?.bell ?? COLD)
// In the axes of the mesh, which some models move within their part.
const exitZ = uniform(0).onObjectUpdate(({ object }) => {
  const heat = heatOf({ object })
  let z = heat?.exitZ ?? 0
  for (let inner = object; heat && inner?.parent?.userData.heat === heat; inner = inner.parent) z -= inner.position.z
  return z
})
const exitRadius = uniform(1).onObjectUpdate((frame) => heatOf(frame)?.exitRadius ?? 1)
const hottest = uniform(COLD).onObjectUpdate((frame) => heatOf(frame)?.skin.hottest ?? COLD)
const into = uniform(new Vector3()).onObjectUpdate((frame) => heatOf(frame)?.skin.into ?? NOWHERE)

/** Dull red from about 800 K, through orange, to yellow-white at 2000 K. */
function glow(kelvin: Node<'float'>): Node<'vec3'> {
  const t = kelvin.sub(780).div(1220).max(0)
  return vec3(t.mul(3), t.mul(t).mul(1.7), t.pow(4).mul(1.2)) as unknown as Node<'vec3'>
}

// In radii of the mouth: hottest in the lower part of the bell, and not on what stands around it.
const upBell = positionLocal.z.sub(exitZ).div(exitRadius)
const onBell = upBell.smoothstep(0.3, 2).oneMinus().mul(positionLocal.xy.length().div(exitRadius).smoothstep(1.05, 1.15).oneMinus())
const facing = normalWorld.dot(into).max(0)

/** For the `emissiveNode` of every part. shortcut: a part in the lee of another glows too, work out the cover if it is seen */
export const heatGlow = glow(bell.mul(onBell) as unknown as Node<'float'>).add(glow(hottest.mul(facing.pow(0.25)) as unknown as Node<'float'>))
