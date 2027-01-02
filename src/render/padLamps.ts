import { Vector3 } from 'three'
import type { Matrix4 } from 'three'
import { uniform, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'

/** From the pad's middle, in its model's own axes with +Z up, as MASTS in scripts/parts/launch_pad.py. */
export const LAMPS = [[-44, -44], [-44, 44], [44, -44], [44, 44]].map(([x, y]) => new Vector3(x, y, 18.4))
/** Metres above the deck that the lamps point at. */
const AIM = 10
/** Candela each. Four of them light the craft about half as much as the sun does. */
const STRENGTH = 7000
export const LAMP_COLOR = [1, 0.82, 0.55] as const

/** The floodlights of the launch pad in sight, in the scene's axes. */
export const padLamps = {
  /** 0 by day, 1 at night. */
  on: uniform(0),
  aim: uniform(new Vector3()),
  places: LAMPS.map(() => uniform(new Vector3())),
}

/** How far the lamps are on with the sun this high (sine). They come on as it nears the horizon. */
export const lampsOn = (sunHeight: number) => 1 - Math.min(1, Math.max(0, (sunHeight - 0.02) / 0.1))

export function placePadLamps(pad: Matrix4, sunHeight: number): void {
  padLamps.on.value = lampsOn(sunHeight)
  padLamps.aim.value.set(0, 0, AIM).applyMatrix4(pad)
  LAMPS.forEach((lamp, i) => padLamps.places[i].value.copy(lamp).applyMatrix4(pad))
}

/** Candela of each lamp now, for the lights that shine on craft. */
export const lampStrength = () => STRENGTH * padLamps.on.value

/** What the pad's own surface gets of them. shortcut: nothing shades it, and the ground beside the pad stays dark, add both if missed */
export function lampLight(position: Node<'vec3'>, normal: Node<'vec3'>): Node<'vec3'> {
  return padLamps.places
    .map((place) => {
      const way = place.sub(position).toVar()
      const distance = way.length()
      const toLamp = way.div(distance).toVar()
      const beam = toLamp.dot(place.sub(padLamps.aim).normalize()).smoothstep(0.55, 0.9)
      return normal.dot(toLamp).max(0).mul(beam).div(distance.mul(distance))
    })
    .reduce((sum, light) => sum.add(light))
    .mul(vec3(...LAMP_COLOR))
    .mul(padLamps.on.mul(STRENGTH / Math.PI)) as unknown as Node<'vec3'>
}
