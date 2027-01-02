/**
 * Worker bridge — owns simulation clock, manages worker lifecycle,
 * routes commands, orchestrates sequential advance: orbital -> vehicle.
 */

import { useCameraStore } from './camera'
import { isFrameDue } from './frameRate'
import { useTrajectoriesStore } from './trajectories'
import { useInputStore } from './input'
import { useManeuverStore } from './maneuver'
import { useMissionStore, type Mission } from './mission'
import { useOrbitPredictionStore } from './orbitPrediction'
import { measureCraft } from './airTables'
import { useVehicleStore } from './vehicle'
import { useAutopilotStore } from './autopilot'
import type { AtmosphereRenderConfig, BodyMeta, VehicleControlMeta } from './trajectories'
import {
  bodyGround,
  closeContact,
  hasGround,
  highestGround,
  isGroundReady,
  lateBodyGround,
  lookAhead,
  openContact,
  startingGround,
  type Craft,
} from './contactGround'
import type { PartInstance, PlannedBurn, SectorPosition, VehicleAero, VehicleAttitude, VehicleEngine, VehicleInit, VehicleResources } from '../sim/types'
import type { BodyResolveMeta } from '../data/sceneDraft'
import type { TrajectoryCurve, VehicleWorkerInbound, VehicleWorkerOutbound } from '../sim/types'
import type { PartDefinition } from '../sim/vehicle/parts'
import { G } from '../sim/constants'
import { computeAttitudeTarget } from '../sim/autopilot'
import { maneuverBurnDirection } from '../sim/maneuverNode'
import { VehicleStructure } from '../sim/vehicle/structure'
import { partDefsFor } from '../data/partCatalog'
import { assembleShip, type Ship } from '../data/ship'
import { loadBuiltInShip } from './shipStorage'
import { applyPartSizes, type PartSize } from '../sim/vehicle/partSizing'
import { maxWarpRate, warpRateToward } from '../sim/warp'
import { evaluateCurve, evaluateCurveVelocity } from '../sim/curves'
import { mat3FromQuaternion, mat3MulVec, vec3Scale } from '../sim/vehicle/mat3'
import { rotationAxisFromAxialTilt } from '../sim/vehicle/referenceFrame'
import { shouldStabilizeAngularVelocityForWarp } from '../sim/vehicle/controls'
import {
  jplEclipticToAppYUpVector,
  vectorToSectorPosition,
} from '../sim/ephemeris'

let orbitalWorker: Worker | null = null
let vehicleWorker: Worker | null = null
let stopMeasuring: (() => void)[] = []
let animFrameId: number | null = null
// Changes on every start and stop, so a start still loading can tell it is no longer wanted.
let currentRun = 0

/**
 * Load a body's plugin bundle (`/data/bodies/<id>/manifest.json`). Only the
 * bodies a scenario references are loaded (the caller maps over
 * `scenario.bodies`), and linked render assets — e.g. the atmosphere config —
 * are fetched separately as game assets, never bundled into the JS. The
 * resolved atmosphere config is attached as `atmosphereRender` for the BodyMeta
 * mapping to pick up.
 */
async function loadBodyDef(id: string): Promise<Record<string, unknown>> {
  const manifest = await fetchJsonOrNull(`/data/bodies/${id}/manifest.json`)
  if (!manifest) throw new Error(`Failed to load body: ${id}`)
  const render = manifest.render as Record<string, unknown> | undefined
  const atmospherePath = render?.atmosphere
  if (typeof atmospherePath === 'string') {
    const atmosphere = await fetchJsonOrNull(atmospherePath)
    if (atmosphere) manifest.atmosphereRender = atmosphere
  }
  return manifest
}

/**
 * Fetch a JSON asset, returning null when it's absent. Guards against dev/SPA
 * servers that answer a missing path with a 200 `index.html` fallback, so a
 * missing manifest yields null (→ a clean "Failed to load body" error) rather
 * than an HTML parse failure, and an optional missing asset stays optional.
 */
async function fetchJsonOrNull(url: string): Promise<Record<string, unknown> | null> {
  const resp = await fetch(url)
  if (!resp.ok) return null
  if (!(resp.headers.get('content-type') ?? '').includes('json')) return null
  try {
    return (await resp.json()) as Record<string, unknown>
  } catch {
    return null
  }
}

// Bridge-owned clock
/** Max real-time advanced per frame (s) — caps backgrounded-tab catch-up. */
const MAX_FRAME_DELTA = 0.25
let simTime = 0
let warpRate = 1
let lastWallTime = 0
let paused = false
// One-shot sim-seconds to advance while paused (editor "step forward").
let pendingStepSeconds = 0
// How much of that to try at once: halved while its ground is missing, as a long step may need more than can be held.
let stepShare = 1
// Sim time an automatic warp is heading for; any manual warp change cancels it.
let warpTarget: number | null = null
// Wall time until which an automatic warp stays at 1x, after its ground did not keep up.
let slowUntil = 0
const SLOW_MS = 2000

// Worker state machine
type WorkerState = 'idle' | 'busy'
let orbitalState: WorkerState = 'idle'
let vehicleState: WorkerState = 'idle'

// Pending vehicle dispatch (waiting for orbital to finish)
let pendingTargetTime: number | null = null
// Latest vehicle target requested while the vehicle worker was still busy.
// Dispatched the moment it goes idle so a slow worker never drops an interval.
let pendingVehicleTarget: number | null = null

// Body metadata for computing G*M
let bodyGMs: [string, number][] = []

// Per-body surface info (for autopilot reference frame)
interface BodySurfaceInfo {
  gm: number
  radius: number
  angularVelocity: number
  rotationAxis: [number, number, number]
}
const bodySurfaceMap = new Map<string, BodySurfaceInfo>()

/** A craft as the worker last described it; not from the store, which may still show the last run. */
interface FlownCraft {
  id: string
  parentId: string
  curve: TrajectoryCurve | null
  control: VehicleControlMeta | null
  /** Whether the engine runs or has been told to. The worker cuts it when warp rises. */
  engineOn: boolean
  /** Where it is at the start of this frame; null until the worker has answered. */
  now: Craft | null
}
const flown = new Map<string, FlownCraft>()

// Latest orbital curves (forwarded to vehicle worker)
let latestOrbitalCurves: TrajectoryCurve[] = []

function sectorPositionToVector(position: {
  sector: [number, number, number]
  local: [number, number, number]
}): [number, number, number] {
  return [
    position.sector[0] * 1_000_000 + position.local[0],
    position.sector[1] * 1_000_000 + position.local[1],
    position.sector[2] * 1_000_000 + position.local[2],
  ]
}

function subtractVector(
  a: [number, number, number],
  b: [number, number, number],
): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function addVector(
  a: [number, number, number],
  b: [number, number, number],
): [number, number, number] {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

/** Resolves to false if the sim was stopped or started again before this start finished. */
/** `ship` flies the mission instead of its own. */
export async function startSim(scenarioId: string, ship?: Ship): Promise<boolean> {
  const run = ++currentRun
  const scenarioResp = await fetch(`/data/scenarios/${scenarioId}.json`)
  if (!scenarioResp.ok) {
    throw new Error(`Failed to load scenario: ${scenarioId} (${scenarioResp.status})`)
  }
  const scenario = await scenarioResp.json()
  if (run !== currentRun) return false
  if (ship) Object.assign(scenario.vehicles[0], { name: ship.name, ship })
  return startSimWithScenario(scenario)
}

/**
 * Load body-resolution metadata (GM, parent, radius, tilt, spin) for a set of
 * bodies. Used by the scene editor to resolve authoring drafts into runtime
 * scenarios. Reuses the same manifest-loading path as `startSim`.
 */
export async function loadBodyResolveMeta(
  ids: string[],
): Promise<Record<string, BodyResolveMeta>> {
  const defs = await Promise.all(ids.map(loadBodyDef))
  const meta: Record<string, BodyResolveMeta> = {}
  for (const def of defs) {
    const physics = def.physics as Record<string, unknown>
    meta[def.id as string] = {
      parentId: (def.parentId as string | null) ?? null,
      gm: (physics.gm as number | undefined) ?? G * (physics.mass as number),
      radius: physics.radius as number,
      axialTilt: physics.axialTilt as number,
      angularVelocity: physics.angularVelocity as number,
    }
  }
  return meta
}

/**
 * Start the sim from an in-memory scenario object (already-parsed JSON). The
 * scene editor uses this to launch a resolved draft without round-tripping
 * through a fetched file; `startSim` fetches then delegates here. Resolves to
 * false if the sim was stopped or started again before this start finished.
 */
export async function startSimWithScenario(scenario: {
  coordinateFrame?: string
  bodies: Record<string, { position: SectorPosition; velocity: [number, number, number]; rotationPhase?: number }>
  vehicles?: Record<string, unknown>[]
  mission?: Mission
}): Promise<boolean> {
  const run = ++currentRun
  useVehicleStore.getState().reset()
  useMissionStore.getState().start(scenario.mission ?? null)
  const isJplEclipticFrame = scenario.coordinateFrame === 'jpl-ecliptic'

  const bodyIds = Object.keys(scenario.bodies)
  const bodyDefs = await Promise.all(bodyIds.map(loadBodyDef))
  if (run !== currentRun) return false

  // Populate body metadata in the trajectory store
  const bodyMetas: BodyMeta[] = bodyDefs.map(
    (def: Record<string, unknown>) => {
      const physics = def.physics as Record<string, unknown>
      const render = def.render as Record<string, unknown>
      return {
        id: def.id as string,
        name: def.name as string,
        parentId: def.parentId as string | null,
        mass: physics.mass as number,
        gm: (physics.gm as number | undefined) ?? G * (physics.mass as number),
        radius: physics.radius as number,
        soiRadius: physics.soiRadius as number | undefined,
        axialTilt: physics.axialTilt as number,
        angularVelocity: physics.angularVelocity as number,
        rotationPhase: (scenario.bodies[def.id as string].rotationPhase as number | undefined) ?? 0,
        color: render.color as string,
        texture: render.texture as string | undefined,
        reliefTexture: render.reliefTexture as string | undefined,
        emissive: (render.emissive as boolean) ?? false,
        minimumLight: (render.minimumLight as number | undefined) ?? 0,
        airHeight: (def.atmosphere as VehicleWorkerAtmosphere | undefined)?.maxAltitude,
        atmosphereRender: def.atmosphereRender as AtmosphereRenderConfig | undefined,
        hasTerrain: def.terrain !== undefined,
      }
    },
  )
  useTrajectoriesStore.getState().setBodies(bodyMetas)

  // Compute G*M pairs for vehicle gravity
  bodyGMs = bodyDefs.map((def: Record<string, unknown>) => {
      const physics = def.physics as Record<string, unknown>
      return [
        def.id as string,
        (physics.gm as number | undefined) ?? G * (physics.mass as number),
      ] as [string, number]
  })
  const bodySurfaces = bodyDefs.map((def: Record<string, unknown>) => {
    const physics = def.physics as Record<string, unknown>
    return [
      def.id as string,
      physics.radius as number,
      physics.angularVelocity as number,
      physics.axialTilt as number,
      def.atmosphere as VehicleWorkerAtmosphere | undefined,
    ] as [string, number, number, number, VehicleWorkerAtmosphere | undefined]
  })

  bodySurfaceMap.clear()
  for (const def of bodyDefs as Record<string, unknown>[]) {
    const physics = def.physics as Record<string, unknown>
    const id = def.id as string
    bodySurfaceMap.set(id, {
      gm: (physics.gm as number | undefined) ?? G * (physics.mass as number),
      radius: physics.radius as number,
      angularVelocity: physics.angularVelocity as number,
      rotationAxis: rotationAxisFromAxialTilt(physics.axialTilt as number),
    })
  }

  // Spawn the orbital worker
  orbitalWorker = new Worker(
    new URL('../sim/orbital/worker.ts', import.meta.url),
    { type: 'module' },
  )

  let resolveOrbitalReady: () => void
  const orbitalReady = new Promise<void>((resolve) => {
    resolveOrbitalReady = resolve
  })

  orbitalWorker.onmessage = (e: MessageEvent) => {
    const msg = e.data
    if (msg.type === 'trajectories') {
      useTrajectoriesStore.getState().updateCurves(msg.curves, msg.simTime)
      latestOrbitalCurves = msg.curves
      orbitalState = 'idle'
      resolveOrbitalReady()

      // Dispatch vehicle worker now that orbital is done
      if (vehicleWorker && pendingTargetTime !== null) {
        dispatchVehicle(pendingTargetTime)
        pendingTargetTime = null
      }
    }
  }

  // Send init to orbital worker
  orbitalWorker.postMessage({
    type: 'init',
    bodies: bodyDefs.map((def: Record<string, unknown>) => {
      const physics = def.physics as Record<string, unknown>
      const bodyId = def.id as string
      const scenarioBody = scenario.bodies[bodyId]
      const position = isJplEclipticFrame
        ? vectorToSectorPosition(
            jplEclipticToAppYUpVector(
              sectorPositionToVector(scenarioBody.position),
            ),
          )
        : scenarioBody.position
      const velocity = isJplEclipticFrame
        ? jplEclipticToAppYUpVector(scenarioBody.velocity)
        : scenarioBody.velocity
      return {
        id: bodyId,
        name: def.name,
        parentId: def.parentId,
        mass: physics.mass,
        gm: (physics.gm as number | undefined) ?? G * (physics.mass as number),
        radius: physics.radius,
        soiRadius: physics.soiRadius,
        position,
        velocity,
      }
    }),
  })

  // Load vehicles
  const vehicles = scenario.vehicles ?? []
  if (vehicles.length > 0) {
    const vehicleMetas = vehicles.map((v: Record<string, unknown>) => ({
      id: v.id as string, name: v.name as string, parentId: v.parentId as string, mesh: v.mesh as string,
    }))
    useTrajectoriesStore.getState().setVehicles(vehicleMetas)
    const playerVehicleId = vehicleMetas[0].id
    useTrajectoriesStore.setState({ playerVehicleId })
    useCameraStore.getState().setFollowTarget(playerVehicleId)
    for (const v of vehicles as Record<string, unknown>[]) {
      // Scenes saved before there were ship files bring their own parts.
      if (v.ship) {
        const ship = typeof v.ship === 'string' ? await loadBuiltInShip(v.ship) : v.ship as Ship
        if (run !== currentRun) return false
        Object.assign(v, assembleShip(ship))
      }
      if (v.parts) {
        const partDefs = partDefsFor(v.parts as PartInstance[], v.partDefs as [string, PartDefinition][] | undefined)
        const savedSizes = await loadSavedPartSizes(partDefs)
        if (run !== currentRun) return false
        Object.assign(v, applyPartSizes(v.parts as PartInstance[], partDefs, savedSizes))
      }
      if (v.resources) {
        const resourcesInput = v.resources as { dryMass: number; fuelMass: number }
        const resources: VehicleResources = {
          ...resourcesInput,
          mass: resourcesInput.dryMass + resourcesInput.fuelMass,
        }
        useVehicleStore.getState().setVehicleModel(v.id as string, {
          resources,
          engine: v.engine as VehicleEngine | undefined,
          attitude: v.attitude as VehicleAttitude | undefined,
          aero: v.aero as VehicleAero | undefined,
          parts: v.parts as PartInstance[] | undefined,
          partDefs: v.partDefs as [string, PartDefinition][] | undefined,
        })
      }
    }

    // Its views can load while the ground is made.
    useTrajectoriesStore.setState({ scene: 'known' })

    await orbitalReady
    if (run !== currentRun) return false

    const groundBodies = bodyMetas.filter((body) => body.hasTerrain)
    const startsAtGround = (parentId: string) => groundBodies.some((body) => body.id === parentId)
    const isCurrent = () => run === currentRun
    if (vehicleMetas.some((v) => startsAtGround(v.parentId))) setWaitingForTerrain(true)
    await openContact(groundBodies.map((body) => ({ id: body.id, gm: body.gm, radius: body.radius, spin: body })), vehicleMetas.map((v) => v.parentId), isCurrent)
    if (run !== currentRun) return false
    const inits: VehicleInit[] = []
    for (const v of vehicles as unknown as VehicleInit[]) {
      let vehiclePosition = v.position
      let vehicleVelocity = v.velocity
      if (isJplEclipticFrame) {
        const parentBody = scenario.bodies[v.parentId as string]
        const parentRawPosition = sectorPositionToVector(parentBody.position)
        const vehicleRawPosition = sectorPositionToVector(v.position)
        const localPosition = subtractVector(vehicleRawPosition, parentRawPosition)
        const parentAppPosition = jplEclipticToAppYUpVector(parentRawPosition)
        const parentAppVelocity = jplEclipticToAppYUpVector(parentBody.velocity)
        const localVelocity = subtractVector(v.velocity, parentBody.velocity)

        vehiclePosition = vectorToSectorPosition(addVector(parentAppPosition, localPosition))
        vehicleVelocity = addVector(parentAppVelocity, localVelocity)
      }

      const parentCurve = latestOrbitalCurves.find((curve) => curve.id === v.parentId)
      const { resources, engine, attitude, aero, parts, partDefs } = useVehicleStore.getState().models[v.id] ?? {}
      const clearance = parts && partDefs ? new VehicleStructure(parts, new Map(partDefs)).groundClearance() : 0
      const groundTiles = startsAtGround(v.parentId) && parentCurve
        ? await startingGround(v.id, v.parentId, subtractVector(sectorPositionToVector(vehiclePosition), parentCurve.p1), clearance, isCurrent)
        : []
      if (run !== currentRun) return false
      inits.push({ id: v.id, parentId: v.parentId, position: vehiclePosition, velocity: vehicleVelocity, resources, engine, attitude, aero, parts, partDefs, groundTiles })
    }
    setWaitingForTerrain(false)

    vehicleWorker = new Worker(
      new URL('../sim/vehicle/worker.ts', import.meta.url),
      { type: 'module' },
    )

    const physics = vehicleWorker

    vehicleWorker.onerror = (e) => {
      console.error('The vehicle worker failed:', e.message)
      if (animFrameId !== null) cancelAnimationFrame(animFrameId)
      setWaitingForTerrain(false)
      useTrajectoriesStore.setState({ flightFailed: true })
    }

    vehicleWorker.onmessage = (e: MessageEvent<VehicleWorkerOutbound>) => {
      const msg = e.data
      if (msg.type === 'vehicle-trajectories') {
        takeCurves(msg.curves)
        // Before the next dispatch, which reads how much of the burn is left.
        for (const [id, deltaV] of Object.entries(msg.burnDeltaV)) recordBurn(id, deltaV)
        vehicleState = 'idle'
        // Flush a target queued while the worker was busy (C1: never drop one).
        if (pendingVehicleTarget !== null) {
          const next = pendingVehicleTarget
          pendingVehicleTarget = null
          dispatchVehicle(next)
        }
      }
      if (msg.type === 'vehicle-controls') {
        // None for a dropped piece, which only falls.
        const craft = flown.get(msg.id)
        if (craft && msg.parentId !== craft.parentId) changeReferenceBody(craft, msg.parentId)
        if (msg.id === useTrajectoriesStore.getState().playerVehicleId) useMissionStore.getState().report(msg.parentId, msg.surfaceState)
        const control: VehicleControlMeta = {
          throttle: msg.throttle,
          orientation: msg.orientation,
          angularVelocity: msg.angularVelocity,
          attitudeTargetKind: msg.attitudeTargetKind,
          surfaceState: msg.surfaceState,
          heldUp: msg.heldUp,
          groundClearance: msg.groundClearance,
          reactionWheelTorque: msg.reactionWheelTorque,
          commandedTorque: msg.commandedTorque,
          mass: msg.mass,
          fuelMass: msg.fuelMass,
          maxThrust: msg.maxThrust,
          isp: msg.isp,
          currentThrust: msg.currentThrust,
          aeroForceWorld: msg.aeroForceWorld,
          currentStage: msg.currentStage,
          canStage: msg.canStage,
          stages: msg.stages,
          centerOfMass: msg.centerOfMass,
          thrustBody: msg.thrustBody,
          torqueBody: msg.torqueBody,
          pressureRatio: msg.pressureRatio,
          centerOfPressure: msg.centerOfPressure,
          centerOfThrust: msg.centerOfThrust,
          dynamicPressure: msg.dynamicPressure,
          mach: msg.mach,
          windAngle: msg.windAngle,
          airDirection: msg.airDirection,
          airMeasured: msg.airMeasured,
          finAngles: msg.finAngles,
          gimbalAngles: msg.gimbalAngles,
        }
        if (craft) craft.control = control
        useTrajectoriesStore.getState().setVehicleControl(msg.id, control)
      }
      if (msg.type === 'vehicle-structure') {
        // Structural-sync: mirror the worker's staging on the outside tree.
        takeCurves(msg.curves)
        const { parts = [], partDefs = [] } = useVehicleStore.getState().models[msg.id] ?? {}
        for (const piece of msg.debris) {
          const own = parts.map((part) => ({ ...part, active: piece.parts.includes(part.instanceId) }))
          useVehicleStore.getState().setVehicleModel(piece.id, { resources: { dryMass: 0, fuelMass: 0 }, parts: own, partDefs, droppedAt: simTime })
          stopMeasuring.push(measureCraft(own, partDefs, (stage, table) => physics.postMessage({ type: 'air-table', id: piece.id, stage, table }, [table.buffer])))
        }
        useVehicleStore.getState().applyStaging(msg.id, msg.jettisoned)
        useTrajectoriesStore.setState(({ debris }) => ({ debris: [...debris, ...msg.debris.map(({ id }) => id)] }))
      }
      if (msg.type === 'debris-gone') useTrajectoriesStore.getState().removeDebris(msg.ids)
    }

    for (const { id, parentId } of inits) flown.set(id, { id, parentId, curve: null, control: null, engineOn: false, now: null })

    vehicleWorker.postMessage({
      type: 'init',
      vehicles: inits,
      bodyCurves: latestOrbitalCurves,
      bodyGMs,
      bodySurfaces,
      bodySois: bodyDefs.map((def) => [
        def.id as string,
        (def.physics as Record<string, unknown>).soiRadius as number | undefined,
      ]),
      ...(groundBodies.length > 0 && { bodyGround: bodyGround() }),
    } satisfies VehicleWorkerInbound)
    stopMeasuring = inits.flatMap(({ id, parts, partDefs }) => parts && partDefs
      ? measureCraft(parts, partDefs, (stage, table) => physics.postMessage({ type: 'air-table', id, stage, table }, [table.buffer]))
      : [])
  }

  if (vehicles.length === 0) useTrajectoriesStore.setState({ scene: 'known' })

  // Start the bridge clock loop
  simTime = 0
  warpRate = 1
  lastWallTime = performance.now()

  function loop(frameTime: number) {
    animFrameId = requestAnimationFrame(loop)
    if (!isFrameDue(frameTime)) return
    const now = performance.now()
    // Clamp the wall-clock delta: a backgrounded tab pauses rAF, so on refocus
    // `now - lastWallTime` can be minutes. Unclamped, that single frame would
    // hand the workers an enormous step (the attitude integrator substeps at
    // 1/60 s and would grind synchronously, hanging the tab). Capping it means
    // the sim effectively idles while hidden and resumes with a small hitch
    // rather than fast-forwarding. Normal slow frames stay well under the cap.
    const wallDelta = Math.min((now - lastWallTime) / 1000, MAX_FRAME_DELTA)
    lastWallTime = now

    // Flush input commands (warp changes)
    flushCommands()
    const late = lateBodyGround()
    const player = playerCraft()
    for (const craft of flown.values()) {
      craft.now = craftNow(craft)
      const tiles = lookAhead(craft.id, craft.now, craft === player)
      if (late.length > 0 || tiles.length > 0) vehicleWorker?.postMessage({ type: 'ground', id: craft.id, tiles, bodyGround: late })
    }
    if (paused) {
      // Editor step-forward: consume a queued one-shot advance even while paused.
      if (pendingStepSeconds > 0 && orbitalWorker && orbitalState === 'idle') {
        const seconds = pendingStepSeconds * stepShare
        if (advanceTo(simTime + seconds)) {
          pendingStepSeconds -= seconds
          stepShare = 1
        } else {
          stepShare = seconds > 1 / 60 ? stepShare / 2 : 1
        }
      } else if (useTrajectoriesStore.getState().waitingForTerrain) {
        setWaitingForTerrain(!isWayReady(simTime))
      }
      return
    }

    const wantedRate = warpTarget === null ? warpRate : warpRateToward(warpTarget - simTime)
    const limit = updateWarpLimit()
    const rate = warpTarget !== null && now < slowUntil ? 1 : Math.min(wantedRate, limit)
    if (rate !== warpRate) applyWarp(rate)
    if (wantedRate === 1) warpTarget = null

    // Dispatch orbital worker if idle. If it is busy, the renderer interpolates existing curves.
    if (orbitalWorker && orbitalState === 'idle') {
      // Compute target time, never stepping past an automatic warp's destination
      const targetTime = () => Math.min(simTime + wallDelta * warpRate, warpTarget ?? Infinity)
      if (warpRate > 1 && !isWayReady(targetTime())) {
        // A low, fast pass may need more ground than can be held. 1x needs far less of it.
        slowUntil = now + SLOW_MS
        applyWarp(1)
      }
      advanceTo(targetTime())
    }
  }
  animFrameId = requestAnimationFrame(loop)
  return true
}

/** Sends the workers to a time, unless ground on the way there is missing: then the clock waits. */
function advanceTo(targetTime: number): boolean {
  const ready = isWayReady(targetTime)
  setWaitingForTerrain(!ready)
  if (!ready) return false
  orbitalState = 'busy'
  pendingTargetTime = vehicleWorker ? targetTime : null
  orbitalWorker?.postMessage({ type: 'advance', targetTime })
  simTime = targetTime
  return true
}

function takeCurves(curves: TrajectoryCurve[]): void {
  useTrajectoriesStore.getState().mergeCurves(curves)
  for (const curve of curves) {
    const craft = flown.get(curve.id)
    if (craft) craft.curve = curve
  }
}

const playerCraft = () => flown.get(useTrajectoriesStore.getState().playerVehicleId)

/** Whether the player's craft has its ground on the way to a time. The clock is the player's: no other craft holds it up. */
function isWayReady(targetTime: number): boolean {
  const craft = playerCraft()
  return !craft || !hasGround(craft.parentId) || (craft.now !== null && isGroundReady(craft.id, craft.now, targetTime))
}

function setWaitingForTerrain(waiting: boolean): void {
  const store = useTrajectoriesStore.getState()
  if (store.waitingForTerrain !== waiting) store.setWaitingForTerrain(waiting)
}

/** A craft where the worker last left it, relative to its reference body; null until the worker has answered. */
function craftNow({ parentId, curve, control, engineOn }: FlownCraft): Craft | null {
  const parentCurve = latestOrbitalCurves.find(({ id }) => id === parentId)
  if (!curve || !control || !parentCurve) return null
  const { p1, v1, t1 } = curve
  const { orientation, thrustBody, mass, maxThrust = 0, groundClearance = 0, surfaceState } = control
  return {
    bodyId: parentId,
    time: t1,
    position: subtractVector(p1, evaluateCurve(parentCurve, t1)),
    velocity: subtractVector(v1, evaluateCurveVelocity(parentCurve, t1)),
    acceleration: thrustBody && mass ? vec3Scale(mat3MulVec(mat3FromQuaternion(orientation), thrustBody), 1 / mass) : [0, 0, 0],
    maxAcceleration: engineOn && mass ? maxThrust / mass : 0,
    clearance: groundClearance,
    flying: surfaceState === 'flying',
  }
}

function dispatchVehicle(targetTime: number): void {
  if (!vehicleWorker) return
  if (vehicleState !== 'idle') {
    // Worker still busy — remember the most recent target and dispatch it when
    // it goes idle, rather than dropping this interval (latest wins).
    pendingVehicleTarget = targetTime
    return
  }
  vehicleState = 'busy'
  const burns: Record<string, PlannedBurn> = {}
  for (const craft of flown.values()) {
    dispatchAutopilotTarget(craft, targetTime)
    const burn = plannedBurn(craft.id)
    if (burn) burns[craft.id] = burn
  }
  vehicleWorker.postMessage({
    type: 'advance',
    targetTime,
    bodyCurves: latestOrbitalCurves,
    burns,
    playerId: playerCraft()?.id,
  } satisfies VehicleWorkerInbound)
}

/** A craft's burn in progress: a node exists and the craft is holding its direction. */
function plannedBurn(id: string): PlannedBurn | undefined {
  if (useAutopilotStore.getState().modes[id] !== 'maneuver') return undefined
  const { nodes, delivered } = useManeuverStore.getState()
  const node = nodes[id]
  const direction = node && maneuverBurnDirection(node)
  if (!direction) return undefined
  const total = Math.hypot(node.deltaV.prograde, node.deltaV.normal, node.deltaV.radial)
  return { direction, remaining: Math.max(0, total - (delivered[id] ?? 0)) }
}

/** Count delivered ΔV; once the burn is complete, drop the node and hold attitude. */
function recordBurn(id: string, deltaV: number): void {
  const burn = plannedBurn(id)
  if (!burn) return
  useManeuverStore.getState().deliver(id, deltaV)
  if (burn.remaining - deltaV > 1e-6) return
  useManeuverStore.getState().clearNode(id)
  useAutopilotStore.getState().setMode(id, 'damp')
}

/**
 * A craft crossed into another body's sphere of influence. The planned node
 * and the predicted orbit were relative to the old body, so they no longer mean
 * anything; for the player's craft, warp drops so the crossing isn't missed.
 */
function changeReferenceBody(craft: FlownCraft, parentId: string): void {
  craft.parentId = parentId
  const store = useTrajectoriesStore.getState()
  store.setVehicles(Object.values(store.vehicles).map((vehicle) =>
    vehicle.id === craft.id ? { ...vehicle, parentId } : vehicle))
  useManeuverStore.getState().clearNode(craft.id)
  useOrbitPredictionStore.getState().clearSnapshot(craft.id)
  if (craft.id !== store.playerVehicleId) return
  warpTarget = null
  if (warpRate !== 1) applyWarp(1)
}

/** Fastest warp allowed where the player's craft is now, published for the HUD. */
function updateWarpLimit(): number {
  const previous = useTrajectoriesStore.getState().maxWarpRate
  const craft = playerCraft()
  const radius = craft && bodySurfaceMap.get(craft.parentId)?.radius
  let limit = Infinity
  if (craft?.now && radius !== undefined) {
    const { position: [x, y, z], velocity: [vx, vy, vz], flying } = craft.now
    const distance = Math.hypot(x, y, z)
    const descentSpeed = -(x * vx + y * vy + z * vz) / distance
    limit = maxWarpRate(distance - radius, descentSpeed, flying, highestGround(craft.parentId))
  }
  if (limit !== previous) useTrajectoriesStore.setState({ maxWarpRate: limit })
  return limit
}

function applyWarp(rate: number): void {
  warpRate = rate
  if (rate > 1) for (const craft of flown.values()) craft.engineOn = false
  useTrajectoriesStore.getState().setWarpRate(rate)
  vehicleWorker?.postMessage({ type: 'set-warp', rate })
}

/** Dimensions saved from the parts sandbox, for the meshes this craft uses. */
async function loadSavedPartSizes(
  partDefs: [string, PartDefinition][],
): Promise<Record<string, Partial<PartSize>>> {
  const meshIds = [...new Set(partDefs.flatMap(([, def]) => def.meshId ?? []))]
  const entries = await Promise.all(meshIds.map(async (id) =>
    [id, (await fetchJsonOrNull(`/models/parts/${id}.params.json`)) ?? {}] as const))
  return Object.fromEntries(entries)
}

function dispatchAutopilotTarget({ id, parentId }: FlownCraft, targetTime: number): void {
  if (!vehicleWorker) return

  // Under warp the worker freezes vehicle attitude, so don't recompute or post
  // seek targets. The autopilot *mode* persists in its store; when warp returns
  // to 1× this resumes and re-derives the live target (e.g. current prograde),
  // rather than restoring a stale pre-warp orientation.
  if (shouldStabilizeAngularVelocityForWarp(warpRate)) return

  const mode = useAutopilotStore.getState().modes[id] ?? 'off'
  const state = useTrajectoriesStore.getState()
  const vehicleCurve = state.curves[id]
  const parentCurve = state.curves[parentId]
  const surface = bodySurfaceMap.get(parentId)
  const control = state.vehicleControls[id]

  if (!vehicleCurve || !parentCurve || !surface) {
    vehicleWorker.postMessage({ type: 'set-attitude-target', id, target: { kind: 'manual' } })
    return
  }

  const vehiclePos = evaluateCurve(vehicleCurve, targetTime)
  const vehicleVel = evaluateCurveVelocity(vehicleCurve, targetTime)
  const parentPos = evaluateCurve(parentCurve, targetTime)
  const parentVel = evaluateCurveVelocity(parentCurve, targetTime)

  const maneuverNode = useManeuverStore.getState().nodes[id]
  const target = computeAttitudeTarget(mode, {
    relativePosition: [
      vehiclePos[0] - parentPos[0],
      vehiclePos[1] - parentPos[1],
      vehiclePos[2] - parentPos[2],
    ],
    relativeVelocity: [
      vehicleVel[0] - parentVel[0],
      vehicleVel[1] - parentVel[1],
      vehicleVel[2] - parentVel[2],
    ],
    parentRadius: surface.radius,
    parentGm: surface.gm,
    parentAngularVelocity: surface.angularVelocity,
    parentRotationAxis: surface.rotationAxis,
    surfaceState: control?.surfaceState ?? 'flying',
    maneuverNode,
  })

  vehicleWorker.postMessage({ type: 'set-attitude-target', id, target })
}

function flushCommands(): void {
  const commands = useInputStore.getState().drain()
  const craft = playerCraft()
  for (const cmd of commands) {
    if (cmd.type === 'set-warp') {
      warpTarget = null
      // Starting a warp cuts the engine, so one that runs already is left alone.
      if (cmd.rate !== warpRate) applyWarp(cmd.rate)
    }
    if (cmd.type === 'warp-to') warpTarget = cmd.targetTime
    if (!craft || !vehicleWorker) continue
    if (cmd.type === 'set-throttle') {
      craft.engineOn = cmd.value > 0
      vehicleWorker.postMessage({ type: 'set-throttle', id: craft.id, value: cmd.value })
    }
    if (cmd.type === 'set-attitude') {
      vehicleWorker.postMessage({
        type: 'set-attitude',
        id: craft.id,
        pitch: cmd.pitch,
        yaw: cmd.yaw,
        roll: cmd.roll,
      })
    }
    if (cmd.type === 'set-attitude-target') {
      vehicleWorker.postMessage({ type: 'set-attitude-target', id: craft.id, target: cmd.target })
    }
    if (cmd.type === 'stage') {
      vehicleWorker.postMessage({ type: 'stage', id: craft.id })
    }
  }
}

export function stopSim(options: { preserveScene?: boolean } = {}): void {
  currentRun++
  if (animFrameId !== null) {
    cancelAnimationFrame(animFrameId)
    animFrameId = null
  }
  if (orbitalWorker) {
    orbitalWorker.terminate()
    orbitalWorker = null
  }
  for (const stop of stopMeasuring) stop()
  stopMeasuring = []
  if (vehicleWorker) {
    vehicleWorker.terminate()
    vehicleWorker = null
  }
  simTime = 0
  warpRate = 1
  paused = false
  pendingStepSeconds = 0
  stepShare = 1
  warpTarget = null
  slowUntil = 0
  orbitalState = 'idle'
  vehicleState = 'idle'
  pendingTargetTime = null
  pendingVehicleTarget = null
  latestOrbitalCurves = []
  closeContact()
  setWaitingForTerrain(false)
  useTrajectoriesStore.setState({ flightFailed: false, debris: [] })
  bodySurfaceMap.clear()
  for (const id of flown.keys()) useOrbitPredictionStore.getState().clearSnapshot(id)
  flown.clear()
  useManeuverStore.getState().reset()
  // preserveScene (the editor's restart-on-apply): keep the trajectory store
  // populated so mounted render components survive the restart. A full reset
  // unmounts every body/orbit-line and the resulting mass geometry disposal
  // intermittently wedges the live WebGPU canvas (destroyed buffers stay
  // referenced by cached submits → the scene pass drops every frame until a
  // later rebuild). The incoming run overwrites curves/bodies/vehicles anyway.
  if (options.preserveScene) return
  useTrajectoriesStore.getState().reset()
  useVehicleStore.getState().reset()
  useAutopilotStore.getState().reset()
  useMissionStore.getState().start(null)
}

export function pauseSim(): void {
  paused = true
  // Freeze the render-side interpolation clock too (getSimTime), or consumers
  // keep extrapolating stale curves while the workers sit still.
  useTrajectoriesStore.getState().setPaused(true)
}

/**
 * Advance the sim by a fixed number of sim-seconds on the next frame, even
 * while paused. Used by the scene editor to step the world forward without
 * leaving edit-mode pause. No-op until the previous step has been dispatched.
 */
export function stepSim(seconds: number): void {
  if (seconds > 0) pendingStepSeconds = seconds
}

export function resumeSim(): void {
  paused = false
  useTrajectoriesStore.getState().setPaused(false)
}

export function isSimPaused(): boolean {
  return paused
}

type VehicleWorkerAtmosphere = {
  loadRadiusMultiplier: number
  model: 'exponential'
  surfaceDensity: number
  scaleHeight: number
  maxAltitude: number
}
