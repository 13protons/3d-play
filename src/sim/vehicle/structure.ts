/**
 * The vehicle worker's mutable structural model: the part tree plus per-tank
 * fuel, wrapping the pure aggregation in `aggregation.ts`. It owns the "what is
 * the craft right now" state — fuel drains into it, staging mutates it — and
 * hands the integrator mass properties, net thrust, and control limits.
 *
 * The single-body craft we ship today is the degenerate 1-part configuration:
 * `VehicleStructure.singleBody(...)` builds a one-part tree (tank + engine +
 * reaction wheel, all at the origin) whose aggregate reproduces the old model
 * exactly — constant inertia, CoM at the origin, thrust along +Z through the
 * CoM with zero torque. So wiring this in changes no numbers for current
 * scenarios; multi-part behaviour only appears once a real tree is authored.
 */

import {
  type DrySkeleton,
  type EngineTerm,
  type ThrustResult,
  type VehicleAggregate,
  aggregate,
  buildSkeleton,
  clampGimbal,
  effectiveIsp,
  effectiveThrust,
  netThrust,
  netThrustGimbaled,
  resolvePartTransforms,
  solveGimbalForTorque,
} from './aggregation'
import { nozzleOf } from './nozzle'
import type { Fin } from '../aero/fins'
import type { PartDefinition } from './parts'
import type { PartInstance, StageSummary } from '../types'
import { vec3Add, vec3Scale, type Vec3 } from './mat3'
import { deltaVBudget } from './thrust'

export type { StageSummary }

export interface SingleBodyConfig {
  dryMass: number
  fuelMass: number
  maxThrust: number
  isp: number
  reactionWheelTorque?: Vec3
}

const SINGLE_BODY_DEF = 'single-body'
const SINGLE_BODY_INSTANCE = 'root'

export class VehicleStructure {
  private parts: PartInstance[]
  private definitions: Map<string, PartDefinition>
  private skeleton: DrySkeleton
  /** Current propellant per tank instance id. */
  private fuel: Map<string, number>
  /** How far each engine is gimbaled and each fin turned now, by instance id; nothing if straight. */
  private gimbals = new Map<string, [number, number]>()
  private finAngles = new Map<string, number>()
  /** Memoized mass properties; invalidated whenever fuel or the skeleton changes. The worker
   *  calls aggregate() several times per step (thrust, MoI, ground clearance), so caching it
   *  between mutations avoids recomputing the same result. */
  private aggregateCache: VehicleAggregate | undefined
  currentStage: number

  constructor(parts: PartInstance[], definitions: Map<string, PartDefinition>, currentStage = 0) {
    this.parts = parts
    this.definitions = definitions
    this.currentStage = currentStage
    this.skeleton = buildSkeleton(parts, definitions)
    this.fuel = new Map(this.skeleton.tanks.map((t) => [t.instanceId, initialFuel(parts, definitions, t.instanceId)]))
  }

  /** Degenerate single-part craft equivalent to the legacy single-body model. */
  static singleBody(config: SingleBodyConfig): VehicleStructure {
    const def: PartDefinition = {
      id: SINGLE_BODY_DEF,
      dryMass: config.dryMass,
      // Inertia is supplied per-step by the worker's diagonal MoI; the spine's
      // own tensor is built from geometry, which for a point-at-origin part is
      // zero. The worker keeps using its authored diagonal MoI for this case.
      inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      modules: [
        { kind: 'tank', capacity: config.fuelMass },
        { kind: 'engine', maxThrust: config.maxThrust, isp: config.isp },
        ...(config.reactionWheelTorque ? [{ kind: 'reactionWheel' as const, torque: config.reactionWheelTorque }] : []),
      ],
    }
    const part: PartInstance = {
      instanceId: SINGLE_BODY_INSTANCE,
      defId: SINGLE_BODY_DEF,
      parentInstanceId: null,
      parentAttachPointId: null,
      myAttachPointId: 'root',
      localPosition: [0, 0, 0],
      localRotation: [0, 0, 0, 1],
      fuel: config.fuelMass,
      stage: 0,
      active: true,
    }
    return new VehicleStructure([part], new Map([[def.id, def]]))
  }

  /** Mass properties for the current fuel state (all active parts). Memoized between mutations. */
  aggregate(): VehicleAggregate {
    if (!this.aggregateCache) this.aggregateCache = aggregate(this.skeleton, this.fuel)
    return this.aggregateCache
  }

  /**
   * Distance from the center of mass to the lowest active part along +Z (the up axis
   * when landed) — the craft's ground clearance. Resting the tracked CoM this far
   * above the surface sits the base on the ground instead of burying the lower half.
   * Bounding-box approximation: each part is half its render length below its centre
   * (parts stack along the spine), whatever its tilt. The meshes of engine parts have a
   * bell, which reaches farther. Zero for the point-mass single-body craft, which has
   * no render geometry.
   */
  groundClearance(): number {
    const transforms = resolvePartTransforms(this.parts)
    let bottom = Number.POSITIVE_INFINITY
    for (const part of this.parts) {
      if (!part.active) continue
      const def = this.definitions.get(part.defId)
      const transform = transforms.get(part.instanceId)
      if (!def || !transform) continue
      const { length = 0 } = def.render ?? {}
      bottom = Math.min(bottom, transform.position[2] - length / 2)
      if (def.meshId && def.modules.some((m) => m.kind === 'engine')) {
        bottom = Math.min(bottom, transform.position[2] + nozzleOf(def).exitZ * transform.rotation[8])
      }
    }
    if (!Number.isFinite(bottom)) return 0
    return Math.max(0, this.aggregate().centerOfMass[2] - bottom)
  }

  /** Engines firing this step — those on parts in the current stage. */
  get engines(): EngineTerm[] {
    return this.skeleton.engines.filter((e) => e.stage === this.currentStage)
  }

  /** Tanks feeding the firing engines (current stage). */
  private get firingTanks() {
    return this.skeleton.tanks.filter((t) => t.stage === this.currentStage)
  }

  get fins(): Fin[] {
    return this.skeleton.fins
  }

  /** Summed reaction-wheel torque per body axis. */
  get reactionWheelTorque(): Vec3 {
    return this.skeleton.reactionWheelTorque
  }

  /** Total drag reference area of the active parts (m²); 0 if none authored. */
  get dragArea(): number {
    return this.skeleton.dragArea
  }

  /** Center of pressure (body frame), area-weighted across the active parts. */
  get centerOfPressure(): Vec3 {
    return this.skeleton.centerOfPressure
  }

  /** Total propellant across every tank (for display / total ΔV). */
  totalFuel(): number {
    let sum = 0
    for (const f of this.fuel.values()) sum += f
    return sum
  }

  /** Propellant available to the firing stage. */
  stageFuel(): number {
    let sum = 0
    for (const t of this.firingTanks) sum += this.fuel.get(t.instanceId) ?? 0
    return sum
  }

  /** Summed max thrust of the firing engines at the given ambient pressure. */
  totalMaxThrust(pressureRatio = 0): number {
    let sum = 0
    for (const e of this.engines) sum += effectiveThrust(e, pressureRatio)
    return sum
  }

  /** Representative Isp at the given ambient pressure (v1: engines share one). */
  isp(pressureRatio = 0): number {
    const first = this.engines[0]
    return first ? effectiveIsp(first, pressureRatio) : 0
  }

  /** Net thrust force + torque (about the CoM) in the body frame. */
  netThrustBody(throttle: number, centerOfMass: Vec3, pressureRatio = 0): ThrustResult {
    return netThrust(this.engines, centerOfMass, throttle, pressureRatio)
  }

  /** Gimbal command realizing a desired pitch/yaw torque about the CoM. */
  solveGimbal(centerOfMass: Vec3, throttle: number, desiredX: number, desiredY: number, pressureRatio = 0): { gx: number, gy: number } {
    return solveGimbalForTorque(this.engines, centerOfMass, throttle, desiredX, desiredY, pressureRatio)
  }

  /** Where the firing engines push together, or undefined if the stage has none. */
  get centerOfThrust(): Vec3 | undefined {
    const total = this.engines.reduce((sum, { maxThrust }) => sum + maxThrust, 0)
    if (!total) return undefined
    return this.engines.reduce<Vec3>((sum, { position, maxThrust }) => vec3Add(sum, vec3Scale(position, maxThrust / total)), [0, 0, 0])
  }

  /** Swings the firing engines towards a gimbal command, as far as they get in `seconds`. */
  moveGimbals(gx: number, gy: number, seconds: number): void {
    for (const { instanceId, gimbalRange, gimbalRate = Infinity, controlLevel = 1 } of this.engines) {
      const [x, y] = this.gimbals.get(instanceId) ?? [0, 0]
      const [toX, toY] = clampGimbal(gx, gy, gimbalRange)
      const [dx, dy] = clampGimbal(toX * controlLevel - x, toY * controlLevel - y, gimbalRate * seconds)
      this.gimbals.set(instanceId, [x + dx, y + dy])
    }
  }

  /** Radians each firing engine that can swing is swung by now. */
  get swungEngines(): [instanceId: string, angles: [number, number]][] {
    return this.engines.filter((e) => e.gimbalRange > 0).map(({ instanceId }) => [instanceId, this.gimbals.get(instanceId) ?? [0, 0]])
  }

  /** Net thrust with the firing engines gimbaled as they are now. */
  netThrustBodyGimbaled(throttle: number, centerOfMass: Vec3, pressureRatio = 0): ThrustResult {
    let [force, torque]: Vec3[] = [[0, 0, 0], [0, 0, 0]]
    for (const engine of this.engines) {
      const [gx, gy] = this.gimbals.get(engine.instanceId) ?? [0, 0]
      const one = netThrustGimbaled([engine], centerOfMass, throttle, gx, gy, pressureRatio)
      force = vec3Add(force, one.force)
      torque = vec3Add(torque, one.torque)
    }
    return { force, torque }
  }

  /** Radians each of `fins` is turned by now. */
  get turnedFins(): number[] {
    return this.fins.map(({ instanceId }) => this.finAngles.get(instanceId) ?? 0)
  }

  /** Turns the fins towards `targets`, or straight without them, as far as they get in `seconds`. */
  moveFins(targets: number[], seconds: number): void {
    this.fins.forEach(({ instanceId, steerRate }, i) => {
      const angle = this.finAngles.get(instanceId) ?? 0
      const most = steerRate * seconds
      this.finAngles.set(instanceId, angle + Math.max(-most, Math.min(most, (targets[i] ?? 0) - angle)))
    })
  }

  /**
   * Remove `burnedKg` of propellant, drawn proportionally from the firing
   * stage's tanks that still hold fuel (v1: per-stage draw, no crossfeed).
   * Clamps at empty.
   */
  drain(burnedKg: number): void {
    if (!(burnedKg > 0)) return
    const available = this.stageFuel()
    if (available <= 0) return
    const fraction = Math.min(burnedKg, available) / available
    for (const t of this.firingTanks) {
      const fuel = this.fuel.get(t.instanceId) ?? 0
      if (fuel > 0) this.fuel.set(t.instanceId, Math.max(0, fuel - fuel * fraction))
    }
    this.aggregateCache = undefined // fuel changed
  }

  /**
   * Per-stage ΔV for the remaining (active) stages, lowest first. Each stage's
   * wet mass is itself + everything above it (payload); its dry mass drops its
   * own propellant. Reflects current fuel, so a partially-burned stage shows its
   * remaining ΔV. v1: stages fire in ascending order, one engine Isp per stage.
   */
  stageSummaries(): StageSummary[] {
    const firingStages = [...new Set(
      this.skeleton.engines.map((e) => e.stage),
    )].sort((a, b) => a - b)

    const partDryMass = (p: PartInstance): number => this.definitions.get(p.defId)?.dryMass ?? 0
    const tankFuel = (instanceId: string): number => this.fuel.get(instanceId) ?? 0
    const active = this.parts.filter((p) => p.active)

    return firingStages.map((stage) => {
      const attached = active.filter((p) => p.stage >= stage)
      const dryStructure = attached.reduce((sum, p) => sum + partDryMass(p), 0)
      const attachedFuel = this.skeleton.tanks
        .filter((t) => t.stage >= stage)
        .reduce((sum, t) => sum + tankFuel(t.instanceId), 0)
      const ownFuel = this.skeleton.tanks
        .filter((t) => t.stage === stage)
        .reduce((sum, t) => sum + tankFuel(t.instanceId), 0)
      const wetMass = dryStructure + attachedFuel
      const dryMass = wetMass - ownFuel
      const isp = this.skeleton.engines.find((e) => e.stage === stage)?.isp ?? 0
      return { stage, wetMass, dryMass, isp, deltaV: deltaVBudget(wetMass, dryMass, isp) }
    })
  }

  /** Total remaining ΔV across all stages. */
  totalDeltaV(): number {
    return this.stageSummaries().reduce((sum, s) => sum + s.deltaV, 0)
  }

  /** The current stage's decouplers. */
  private firingDecouplers() {
    return this.parts.filter((part) => part.active && part.stage === this.currentStage).flatMap((part) => {
      const decoupler = this.definitions.get(part.defId)?.modules.find((mod) => mod.kind === 'decoupler')
      return decoupler ? [{ part, decoupler }] : []
    })
  }

  /** How hard firing the current stage pushes what stays (N·s). */
  separationPush(): number {
    return this.canStage() && this.keptByDecouplers() ? this.firingDecouplers().reduce((sum, { decoupler }) => sum + (decoupler.push ?? 0), 0) : 0
  }

  /**
   * What stays joined to the last stage's parts once the current decouplers have cut; null if that cuts nothing off.
   * shortcut: fuel, engines, delta-v and the air tables still go by stage number, so the numbers must match the
   * joints. Work them out from the joints once players build their own.
   */
  private keptByDecouplers(): Set<string> | null {
    const firing = this.firingDecouplers()
    if (firing.length === 0) return null
    const cut = (id: string | null, point: string | null) => firing.some(({ part, decoupler }) => part.instanceId === id && decoupler.cuts === point)
    const active = this.parts.filter((part) => part.active)
    const joints = active.filter((part) => part.parentInstanceId && !cut(part.instanceId, part.myAttachPointId) && !cut(part.parentInstanceId, part.parentAttachPointId))
    const last = Math.max(...active.map(({ stage }) => stage))
    const kept = new Set(active.filter(({ stage }) => stage === last).map(({ instanceId }) => instanceId))
    for (let before = -1; before !== kept.size;) {
      before = kept.size
      for (const { instanceId, parentInstanceId } of joints) {
        if (kept.has(instanceId)) kept.add(parentInstanceId!)
        else if (kept.has(parentInstanceId!)) kept.add(instanceId)
      }
    }
    return kept.size < active.length ? kept : null
  }

  /** True while a later stage exists to advance to. */
  canStage(): boolean {
    return this.parts.some((p) => p.active && p.stage > this.currentStage)
  }

  /**
   * Fire the current stage: jettison what its decouplers cut off, or its active
   * parts if it has none, advance to the next stage, and rebuild the skeleton +
   * fuel map for the new active set.
   * Returns the jettisoned instance ids for the structural-sync event. A no-op
   * (empty array) when no later stage exists.
   */
  stage(): string[] {
    if (!this.canStage()) return []
    const jettisoned: string[] = []
    const kept = this.keptByDecouplers()
    for (const part of this.parts) {
      if (part.active && (kept ? !kept.has(part.instanceId) : part.stage === this.currentStage)) {
        part.active = false
        jettisoned.push(part.instanceId)
      }
    }
    this.currentStage += 1
    this.skeleton = buildSkeleton(this.parts, this.definitions)
    this.aggregateCache = undefined // skeleton changed
    // Keep only fuel for tanks that survived; seed any newly-relevant tanks.
    const survivors = new Map<string, number>()
    for (const tank of this.skeleton.tanks) survivors.set(tank.instanceId, this.fuel.get(tank.instanceId) ?? 0)
    this.fuel = survivors
    return jettisoned
  }
}

function initialFuel(
  parts: PartInstance[],
  definitions: Map<string, PartDefinition>,
  instanceId: string,
): number {
  const part = parts.find((p) => p.instanceId === instanceId)
  if (!part) return 0
  if (typeof part.fuel === 'number') return part.fuel
  // Default a tank to full from its definition's capacity.
  const def = definitions.get(part.defId)
  const tank = def?.modules.find((m) => m.kind === 'tank')
  return tank && tank.kind === 'tank' ? tank.capacity : 0
}
