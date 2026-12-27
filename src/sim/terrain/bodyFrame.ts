import type { Vec3 } from './cube'

export interface BodySpin {
  rotationPhase: number
  angularVelocity: number
  /** Degrees. */
  axialTilt: number
}

// The renderer draws a body as Rz(tilt) · Ry(phase + ω·t); these must agree with it.
export function toBodyFixed(vector: Vec3, spin: BodySpin, time: number): Vec3 {
  const untilted = rotateZ(vector, -(spin.axialTilt * Math.PI) / 180)
  return rotateY(untilted, -(spin.rotationPhase + spin.angularVelocity * time))
}

export function fromBodyFixed(vector: Vec3, spin: BodySpin, time: number): Vec3 {
  const spun = rotateY(vector, spin.rotationPhase + spin.angularVelocity * time)
  return rotateZ(spun, (spin.axialTilt * Math.PI) / 180)
}

function rotateY([x, y, z]: Vec3, angle: number): Vec3 {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  return [x * cos + z * sin, y, z * cos - x * sin]
}

function rotateZ([x, y, z]: Vec3, angle: number): Vec3 {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  return [x * cos - y * sin, x * sin + y * cos, z]
}
