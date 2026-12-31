import type { Vec3 } from './cube'
import type { PlacedModel } from './messages'

/** Where a body has a launch pad: degrees, and the metres above the reference radius of the levelled ground around it. */
export interface LaunchPad { latitude: number; longitude: number; height: number }

/** Half the width of each square and how far its top is above the levelled ground, in metres. */
export const SLAB = { half: 50, top: 1 }
export const BLOCK = { half: 16, top: 9 }
/** The ground is levelled to the first, and is itself again from the second. */
const LEVELLED = [65, 110]

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** Body-fixed directions at the pad. */
export function padFrame({ latitude, longitude }: LaunchPad): { up: Vec3; east: Vec3; north: Vec3 } {
  const [lat, lon] = [latitude, longitude].map((degrees) => (degrees * Math.PI) / 180)
  return {
    up: [Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon)],
    east: [-Math.sin(lon), 0, -Math.cos(lon)],
    north: [-Math.sin(lat) * Math.cos(lon), Math.cos(lat), Math.sin(lat) * Math.sin(lon)],
  }
}

export function placePad(pad: LaunchPad, radius: number): PlacedModel {
  const { up, north } = padFrame(pad)
  return { model: 'launchPad', position: up.map((way) => way * (radius + pad.height)) as Vec3, north }
}

/** How far a direction is aside of the pad's middle, in metres along its nearest side; Infinity on the far side of the body. */
function asideOf(pad: LaunchPad, radius: number): (direction: Vec3) => number {
  const { up, east, north } = padFrame(pad)
  return (direction) => dot(direction, up) < 0 ? Infinity
    : Math.max(Math.abs(dot(direction, east)), Math.abs(dot(direction, north))) * radius / Math.hypot(...direction)
}

/** The ground levelled for the pad. It stays well under the concrete, so it never shows through. */
export function withPad(pad: LaunchPad, radius: number, natural: (direction: Vec3, smallestFeature: number) => number): typeof natural {
  const asideAt = asideOf(pad, radius)
  return (direction, smallestFeature) => {
    const aside = asideAt(direction)
    if (aside >= LEVELLED[1]) return natural(direction, smallestFeature)
    if (aside <= LEVELLED[0]) return pad.height
    const t = (aside - LEVELLED[0]) / (LEVELLED[1] - LEVELLED[0])
    return pad.height + (natural(direction, smallestFeature) - pad.height) * t * t * (3 - 2 * t)
  }
}

/** The top of the concrete, which craft stand on; -Infinity beside it. The flame trench and its hole count as covered. */
export function padTop(pad: LaunchPad, radius: number): (direction: Vec3) => number {
  const asideAt = asideOf(pad, radius)
  return (direction) => {
    const aside = asideAt(direction)
    return aside <= BLOCK.half ? pad.height + BLOCK.top : aside <= SLAB.half ? pad.height + SLAB.top : -Infinity
  }
}
