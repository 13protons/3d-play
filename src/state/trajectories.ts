import { create } from 'zustand'
import type { AttitudeTarget, StageSummary, TrajectoryCurve } from '../sim/types'

export interface VehicleMeta {
  id: string
  name: string
  parentId: string
  mesh: string
}

export interface VehicleControlMeta {
  throttle: number
  orientation: [number, number, number, number]
  angularVelocity: [number, number, number]
  attitudeTargetKind: AttitudeTarget['kind']
  surfaceState: 'flying' | 'landed' | 'crashed'
  /** Flying by its engine, but too weakly to leave the ground. */
  heldUp?: boolean
  /** Height of the tracked point above the base, metres; 0 for a point-mass craft. */
  groundClearance?: number
  reactionWheelTorque?: [number, number, number]
  commandedTorque?: [number, number, number]
  mass?: number
  fuelMass?: number
  maxThrust?: number
  isp?: number
  currentThrust?: number
  aeroForceWorld?: [number, number, number]
  currentStage?: number
  canStage?: boolean
  stages?: StageSummary[]
  centerOfMass?: [number, number, number]
  thrustBody?: [number, number, number]
  torqueBody?: [number, number, number]
  pressureRatio?: number
  centerOfPressure?: [number, number, number]
  /** Body-frame point the firing stage's engines push at together. */
  centerOfThrust?: [number, number, number]
  /** Pa. */
  dynamicPressure?: number
  mach?: number
  /** Radians between the nose and the way the craft moves through the air. */
  windAngle?: number
  /** Unit vector of the way the craft moves through the air, in the world frame. */
  airDirection?: [number, number, number]
  /** Whether the loads come from the craft's measured shape, not from simple drag. */
  airMeasured?: boolean
  /** Radians each fin is turned by, by part. */
  finAngles?: [instanceId: string, angle: number][]
  /** Radians each firing engine is swung by about the body's X and Y, by part. */
  gimbalAngles?: [instanceId: string, angles: [number, number]][]
}

/**
 * Render-side atmosphere config, loaded as a per-body game asset (e.g.
 * `/data/bodies/<id>/atmosphere.json`) — distinct from the physics
 * `InlineAtmosphere` the sim worker uses for drag. All lengths are in metres
 * (scene units == metres for bodies), so the per-metre scattering coefficients
 * apply directly with no rescale.
 */
export interface AtmosphereRenderConfig {
  /** Atmosphere top above the surface, in metres — radius of the scattering shell. */
  shellHeight: number
  rayleigh: {
    /** Per-metre Rayleigh scattering coefficients, RGB. */
    coefficients: [number, number, number]
    scaleHeight: number
  }
  /** Dust and droplets. Per-metre, RGB, so dust can have a colour. */
  mie: {
    scattering: [number, number, number]
    absorption: [number, number, number]
    scaleHeight: number
    /** Henyey-Greenstein anisotropy g (forward-scatter sun glow), 0..1. */
    anisotropy: [number, number, number]
  }
  /** A layer that only absorbs, fading linearly to nothing at `halfWidth` (Earth's ozone). */
  absorption?: {
    coefficients: [number, number, number]
    centerHeight: number
    halfWidth: number
  }
  /** Tint far ground fades toward on the orbital map. */
  hazeColor?: string
}

export interface BodyMeta {
  id: string
  name: string
  parentId: string | null
  mass: number
  gm: number
  radius: number
  /** Sphere-of-influence radius (m), where this body's gravity takes over. */
  soiRadius?: number
  axialTilt: number
  angularVelocity: number
  rotationPhase: number
  color: string
  texture?: string
  /** The ground's slopes to the east (red) and north (green), and how shallow the sea is (blue); see planetPicture.py. */
  reliefTexture?: string
  emissive: boolean
  minimumLight: number
  /** Height of the top of the air, in metres; absent where there is none. */
  airHeight?: number
  /** Present only for bodies whose plugin bundle links an atmosphere asset. */
  atmosphereRender?: AtmosphereRenderConfig
  /** Whether its manifest describes terrain; such ground is lit as dust without air over it. */
  hasTerrain?: boolean
}

/**
 * Replace an id-keyed map, preserving object identity for entries whose content
 * is unchanged (JSON-equal). Render components memoize materials/geometry on
 * these references — churning identity on every sim restart forces a
 * dispose/rebuild wave across the whole scene, which three's WebGPU backend
 * intermittently mishandles (destroyed buffers left in cached submits → the
 * render pass silently drops every frame).
 */
function stableEntityMap<T extends { id: string }>(
  previous: Record<string, T>,
  next: T[],
): Record<string, T> {
  return Object.fromEntries(
    next.map((entry) => {
      const prev = previous[entry.id]
      const keep = prev && JSON.stringify(prev) === JSON.stringify(entry)
      return [entry.id, keep ? prev : entry]
    }),
  )
}

interface TrajectoriesState {
  curves: Record<string, TrajectoryCurve>
  bodies: Record<string, BodyMeta>
  vehicles: Record<string, VehicleMeta>
  /** Dropped pieces that still fly near the player's craft. Their curves and controls are kept as those of `vehicles`. */
  debris: string[]
  /** The craft that the player flies; empty while there is none. */
  playerVehicleId: string
  vehicleControls: Record<string, VehicleControlMeta>
  simTime: number
  warpRate: number
  /** Fastest warp allowed at the craft's current height. */
  maxWarpRate: number
  /** `loading` until the craft and bodies are known, `known` until the first view of them is complete. */
  scene: 'loading' | 'known' | 'ready'
  /** The sim clock is held until the ground has arrived. */
  waitingForTerrain: boolean
  /** The vehicle worker failed, so the sim clock has stopped for good. */
  flightFailed: boolean
  lastUpdateWallTime: number
  /** Mirrors the bridge clock's pause flag so the read-side time stops too. */
  paused: boolean

  updateCurves: (curves: TrajectoryCurve[], simTime: number) => void
  /** Merge curves into the store without touching simTime. Used by vehicle worker. */
  mergeCurves: (curves: TrajectoryCurve[]) => void
  removeDebris: (ids: string[]) => void
  setBodies: (bodies: BodyMeta[]) => void
  setVehicles: (vehicles: VehicleMeta[]) => void
  setVehicleControl: (vehicleId: string, control: VehicleControlMeta) => void
  setWarpRate: (rate: number) => void
  setPaused: (paused: boolean) => void
  setWaitingForTerrain: (waiting: boolean) => void
  reset: () => void
  /** Interpolated sim time — use this everywhere for consistent positioning. */
  getSimTime: () => number
}

export const useTrajectoriesStore = create<TrajectoriesState>((set, get) => ({
  curves: {},
  bodies: {},
  vehicles: {},
  debris: [],
  playerVehicleId: '',
  vehicleControls: {},
  simTime: 0,
  warpRate: 1,
  maxWarpRate: Infinity,
  scene: 'loading',
  waitingForTerrain: false,
  flightFailed: false,
  lastUpdateWallTime: performance.now(),
  paused: false,

  updateCurves: (curves, simTime) =>
    set((state) => {
      const updated = { ...state.curves }
      for (const curve of curves) {
        updated[curve.id] = curve
      }
      return { curves: updated, simTime, lastUpdateWallTime: performance.now() }
    }),

  mergeCurves: (curves) =>
    set((state) => {
      const updated = { ...state.curves }
      for (const curve of curves) {
        updated[curve.id] = curve
      }
      return { curves: updated }
    }),

  removeDebris: (ids) =>
    set((state) => {
      const without = <T,>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([id]) => !ids.includes(id)))
      return { debris: state.debris.filter((id) => !ids.includes(id)), curves: without(state.curves), vehicleControls: without(state.vehicleControls) }
    }),

  setBodies: (bodies) =>
    set((state) => ({
      bodies: stableEntityMap(state.bodies, bodies),
    })),

  setVehicles: (vehicles) =>
    set((state) => ({
      vehicles: stableEntityMap(state.vehicles, vehicles),
    })),

  setVehicleControl: (vehicleId, control) =>
    set((state) => ({
      vehicleControls: { ...state.vehicleControls, [vehicleId]: control },
    })),

  setWarpRate: (rate) => set({ warpRate: rate }),

  // Re-anchor the interpolation clock on resume so the paused wall-time isn't
  // counted as elapsed sim-time (which would make getSimTime jump forward).
  setPaused: (paused) =>
    set(paused ? { paused: true } : { paused: false, lastUpdateWallTime: performance.now() }),

  setWaitingForTerrain: (waiting) =>
    set(waiting ? { waitingForTerrain: true } : { waitingForTerrain: false, lastUpdateWallTime: performance.now() }),

  getSimTime: () => {
    const { simTime, warpRate, lastUpdateWallTime, paused, waitingForTerrain, flightFailed } = get()
    // While paused, waiting for ground, or failed, the bridge isn't advancing the workers, so freeze the
    // read-side clock too — otherwise wall-clock interpolation marches on and
    // consumers extrapolate stale curves (orbit predictions diverge to escape).
    if (paused || waitingForTerrain || flightFailed || warpRate > 100) return simTime
    // At high warp, worker updates carry enough sim-time per tick
    // that interpolation just causes overshoot. Only interpolate at low warp.
    const wallDelta = (performance.now() - lastUpdateWallTime) / 1000
    return simTime + wallDelta * warpRate
  },

  reset: () =>
    set({
      curves: {},
      bodies: {},
      vehicles: {},
      debris: [],
      playerVehicleId: '',
      vehicleControls: {},
      simTime: 0,
      warpRate: 1,
      maxWarpRate: Infinity,
      scene: 'loading',
      waitingForTerrain: false,
      flightFailed: false,
      lastUpdateWallTime: performance.now(),
      paused: false,
    }),
}))
