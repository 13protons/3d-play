import type { Vec3 } from './cube'
import type { PlacedModel } from './messages'

/** Where a body has a launch pad: degrees, and the metres above the reference radius of the levelled ground around it. */
export interface LaunchPad { latitude: number; longitude: number; height: number }

/** Half the width of each square and how far its top is above the levelled ground, in metres. */
export const SLAB = { half: 50, top: 0.3 }
export const BLOCK = { half: 16, top: 2 }
/** The ground is levelled to the first, and is itself again from the second. */
const LEVELLED = [65, 110]
/** The ground rises this far inside the concrete, or its slope would show: its finest points are 4.8 m apart, 6.8 m across a cell. */
const INSIDE = 7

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

/** The ground with the pad in it, which craft stand on: the tops of the slab and block, and level ground around them. */
export function withPad(pad: LaunchPad, radius: number, natural: (direction: Vec3, smallestFeature: number) => number): typeof natural {
  const { up, east, north } = padFrame(pad)
  return (direction, smallestFeature) => {
    const scale = radius / Math.hypot(...direction)
    const aside = Math.max(Math.abs(dot(direction, east)), Math.abs(dot(direction, north))) * scale
    if (aside >= LEVELLED[1] || dot(direction, up) < 0) return natural(direction, smallestFeature)
    if (aside <= BLOCK.half - INSIDE) return pad.height + BLOCK.top
    if (aside <= SLAB.half - INSIDE) return pad.height + SLAB.top
    if (aside <= LEVELLED[0]) return pad.height
    const t = (aside - LEVELLED[0]) / (LEVELLED[1] - LEVELLED[0])
    return pad.height + (natural(direction, smallestFeature) - pad.height) * t * t * (3 - 2 * t)
  }
}
