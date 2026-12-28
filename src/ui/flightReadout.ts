import type { AutopilotMode } from '../sim/autopilot'

type Vec3 = [number, number, number]

export interface FlightReadoutInput {
  vehiclePosition: Vec3
  vehicleVelocity: Vec3
  parentPosition: Vec3
  parentVelocity: Vec3
  parentRadius: number
  referenceVelocity?: Vec3
  /** Metres of the ground straight below above `parentRadius`; null when none is known. */
  groundHeight?: number | null
  /** Height of the tracked point above the craft's base, for a craft at rest. */
  groundClearance?: number
}

export interface FlightReadout {
  altitude: number
  speed: number
  radialSpeed: number
  heightOverGround: number | null
}

export interface FlightTelemetryRow {
  label: string
  value: string
}

/** Metres over the ground. */
const GROUND_READING_BELOW = 15_000

export function computeFlightReadout({
  vehiclePosition,
  vehicleVelocity,
  parentPosition,
  parentVelocity,
  parentRadius,
  referenceVelocity,
  groundHeight,
  groundClearance = 0,
}: FlightReadoutInput): FlightReadout {
  const relPos = subtract(vehiclePosition, parentPosition)
  const relVel = referenceVelocity ?? subtract(vehicleVelocity, parentVelocity)
  const distance = mag(relPos)
  const radialUnit = distance > 0 ? scale(relPos, 1 / distance) : [1, 0, 0] as Vec3

  const altitude = distance - parentRadius

  return {
    altitude,
    heightOverGround: groundHeight == null ? null : altitude - groundHeight - groundClearance,
    speed: mag(relVel),
    radialSpeed: dot(relVel, radialUnit),
  }
}

export function formatFlightNumber(value: number, unit: 'm' | 'm/s'): string {
  const displayValue = Math.abs(value) < 0.5 ? 0 : value
  const abs = Math.abs(displayValue)
  if (unit === 'm') {
    if (abs >= 10_000) return `${(displayValue / 1000).toFixed(1)} km`
    return `${displayValue.toFixed(0)} m`
  }

  if (abs >= 1_000) return `${(displayValue / 1000).toFixed(1)} km/s`
  return `${displayValue.toFixed(0)} m/s`
}

export function flightTelemetryRows({
  readout,
  mass,
}: {
  readout: FlightReadout
  throttle: number
  angularVelocity: Vec3
  surfaceState: 'flying' | 'landed' | 'crashed'
  autopilotMode?: AutopilotMode
  mass?: number
  maxThrust?: number
}): FlightTelemetryRow[] {
  const { heightOverGround } = readout
  const overGround = heightOverGround !== null && heightOverGround < GROUND_READING_BELOW
  // ALT/VEL/VERT feed the left card; MASS the right card. Orbital closure +
  // PE/AP and vehicle state now live on the navball's shelves.
  const rows: FlightTelemetryRow[] = [
    overGround
      ? { label: 'GROUND', value: formatFlightNumber(heightOverGround, 'm') }
      : { label: 'ALT', value: formatFlightNumber(readout.altitude, 'm') },
    { label: 'VEL', value: formatFlightNumber(readout.speed, 'm/s') },
    { label: 'VERT', value: formatFlightNumber(readout.radialSpeed, 'm/s') },
  ]
  if (mass !== undefined) rows.push({ label: 'MASS', value: `${mass.toFixed(0)} kg` })
  return rows
}

function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function scale(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s]
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function mag(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2])
}
