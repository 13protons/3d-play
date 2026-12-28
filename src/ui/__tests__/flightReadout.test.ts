import { describe, expect, it } from 'vitest'
import { computeFlightReadout, flightTelemetryRows, formatFlightNumber } from '../flightReadout'
import { bottomShelfRows } from '../Navball'

describe('computeFlightReadout', () => {
  it('computes altitude, relative speed, and radial speed from vehicle and parent states', () => {
    const readout = computeFlightReadout({
      vehiclePosition: [7_000_000, 0, 0],
      vehicleVelocity: [100, 0, 7_500],
      parentPosition: [0, 0, 0],
      parentVelocity: [0, 0, 0],
      parentRadius: 6_371_000,
    })

    expect(readout.altitude).toBe(629_000)
    expect(readout.speed).toBeCloseTo(7_500.6666, 3)
    expect(readout.radialSpeed).toBeCloseTo(100)
  })

  it('uses parent-relative velocity for orbital speed', () => {
    const readout = computeFlightReadout({
      vehiclePosition: [7_000_000, 0, 0],
      vehicleVelocity: [0, 0, 37_500],
      parentPosition: [0, 0, 0],
      parentVelocity: [0, 0, 30_000],
      parentRadius: 6_371_000,
    })

    expect(readout.speed).toBe(7_500)
  })

  it('uses reference velocity when provided for surface-relative speed', () => {
    const readout = computeFlightReadout({
      vehiclePosition: [7_000_000, 0, 0],
      vehicleVelocity: [0, 0, 37_500],
      parentPosition: [0, 0, 0],
      parentVelocity: [0, 0, 30_000],
      parentRadius: 6_371_000,
      referenceVelocity: [100, 0, 425],
    })

    expect(readout.speed).toBeCloseTo(436.6, 1)
    expect(readout.radialSpeed).toBeCloseTo(100)
  })
})

describe('formatFlightNumber', () => {
  it('formats meters and kilometers compactly', () => {
    expect(formatFlightNumber(950, 'm')).toBe('950 m')
    expect(formatFlightNumber(12_345, 'm')).toBe('12.3 km')
  })

  it('formats speed units compactly', () => {
    expect(formatFlightNumber(123.4, 'm/s')).toBe('123 m/s')
    expect(formatFlightNumber(7_543, 'm/s')).toBe('7.5 km/s')
  })

  it('clamps tiny signed values to zero', () => {
    expect(formatFlightNumber(-0.0001, 'm/s')).toBe('0 m/s')
    expect(formatFlightNumber(-0.0001, 'm')).toBe('0 m')
  })
})

describe('flightTelemetryRows', () => {
  const baseRowsInput = {
    readout: {
      altitude: 400_000,
      speed: 7_650,
      radialSpeed: -12,
      heightOverGround: null,
    },
    throttle: 1,
    angularVelocity: [0.25, -0.5, 0] as [number, number, number],
    surfaceState: 'flying' as const,
  }

  it('formats vehicle telemetry for the navball panel without acceleration', () => {
    const rows = flightTelemetryRows({
      readout: {
        altitude: 400_000,
        speed: 7_650,
        radialSpeed: -12,
        heightOverGround: null,
      },
      throttle: 1,
      angularVelocity: [0.25, -0.5, 0],
      surfaceState: 'landed',
      autopilotMode: 'damp',
      mass: 9000,
      maxThrust: 300000,
    })

    expect(rows).toEqual([
      { label: 'ALT', value: '400.0 km' },
      { label: 'VEL', value: '7.7 km/s' },
      { label: 'VERT', value: '-12 m/s' },
      { label: 'MASS', value: '9000 kg' },
    ])
    expect(rows.map((row) => row.label)).not.toContain('ACC')
    expect(rows.map((row) => row.label)).not.toContain('RATE')
    expect(rows.map((row) => row.label)).not.toContain('STATE')
    expect(rows.map((row) => row.label)).not.toContain('THR')
    expect(rows.map((row) => row.label)).not.toContain('FORCE')
    expect(rows.map((row) => row.label)).not.toContain('MODE')
  })

  it('no longer emits orbit rows (ORB/PE/AP moved to the navball shelf)', () => {
    const rows = flightTelemetryRows(baseRowsInput)
    const labels = rows.map((row) => row.label)
    expect(labels).not.toContain('ORB')
    expect(labels).not.toContain('PE')
    expect(labels).not.toContain('AP')
  })
})

describe('height over ground', () => {
  const radius = 1_737_400
  const rowsAt = (altitude: number, groundHeight?: number | null, groundClearance?: number) => {
    const readout = computeFlightReadout({
      vehiclePosition: [radius + altitude, 0, 0],
      vehicleVelocity: [0, 0, 0],
      parentPosition: [0, 0, 0],
      parentVelocity: [0, 0, 0],
      parentRadius: radius,
      groundHeight,
      groundClearance,
    })
    return { readout, rows: flightTelemetryRows({ readout, throttle: 0, angularVelocity: [0, 0, 0], surfaceState: 'flying' }) }
  }

  it('shows GROUND below 15 km and ALT above', () => {
    expect(rowsAt(16_000, 1_001).rows[0]).toEqual({ label: 'GROUND', value: '15.0 km' })
    expect(rowsAt(16_000, 999).rows[0]).toEqual({ label: 'ALT', value: '16.0 km' })
  })

  it('measures from the ground, not the reference sphere', () => {
    const { readout, rows } = rowsAt(-1_900, -2_000)
    expect(readout.heightOverGround).toBeCloseTo(100)
    expect(rows[0]).toEqual({ label: 'GROUND', value: '100 m' })
  })

  it('takes off the ground clearance, and keeps a negative height', () => {
    expect(rowsAt(10, 0, 4).readout.heightOverGround).toBeCloseTo(6)
    expect(rowsAt(4, 500, 4).rows[0]).toEqual({ label: 'GROUND', value: '-500 m' })
  })

  it('takes the clearance off in flight as on the ground, so that nothing jumps at touchdown', () => {
    const [falling, down] = [rowsAt(4.01, 0, 4), rowsAt(4, 0, 4)]
    expect(falling.readout.heightOverGround).toBeCloseTo(0.01)
    expect(down.readout.heightOverGround).toBeCloseTo(0)
  })

  it('keeps ALT when no ground is loaded', () => {
    const { readout, rows } = rowsAt(100)
    expect(readout.heightOverGround).toBeNull()
    expect(rows[0].label).toBe('ALT')
  })

  it('keeps ALT over a flat body with no terrain', () => {
    const { readout, rows } = rowsAt(100, null)
    expect(readout.heightOverGround).toBeNull()
    expect(rows[0]).toEqual({ label: 'ALT', value: '100 m' })
  })
})

describe('bottomShelfRows', () => {
  const rows = [
    { label: 'GROUND', value: '900 m' },
    { label: 'VEL', value: '40 m/s' },
    { label: 'VERT', value: '-12 m/s' },
    { label: 'MASS', value: '9000 kg' },
  ]
  const orbit = (kind: 'closed' | 'open' | 'impacting') => ({ kind, periapsisAltitude: -1, apoapsisAltitude: null })

  it('adds VERT beside VEL on a suborbital path, negative when descending', () => {
    expect(bottomShelfRows(rows, orbit('impacting'), 'flying')).toEqual(rows.slice(0, 3))
    expect(bottomShelfRows(rows, orbit('impacting'), 'flying')[2].value).toBe('-12 m/s')
  })

  it('leaves VERT out in a stable orbit, on an escape path and when landed', () => {
    const two = rows.slice(0, 2)
    expect(bottomShelfRows(rows, orbit('closed'), 'flying')).toEqual(two)
    expect(bottomShelfRows(rows, orbit('open'), 'flying')).toEqual(two)
    expect(bottomShelfRows(rows, orbit('impacting'), 'landed')).toEqual(two)
    expect(bottomShelfRows(rows, undefined, 'flying')).toEqual(two)
  })
})
