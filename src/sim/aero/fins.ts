/**
 * Fins, worked out as they fly: the pictures of measure.ts miss most of the lift of a thin wing at a small angle.
 * All in the craft's body frame.
 */
import { mat3Inverse, mat3MulVec, vec3Add, vec3Cross, vec3Dot, vec3Scale, vec3Sub, type Mat3, type Vec3 } from '../vehicle/mat3'

/** A flat fin. `span` runs along `out`, `chord` along `forward`, and `position` is its middle. */
export interface Fin {
  instanceId: string
  position: Vec3
  out: Vec3
  normal: Vec3
  forward: Vec3
  span: number
  chord: number
  /** Radians it can turn either way about `out`; 0 if fixed. */
  steerRange: number
  /** Radians per second. */
  steerRate: number
  /** See PartInstance. */
  controlLevel: number
}

/** The craft's own motion through the air. */
export interface Flow {
  velocity: Vec3
  spin: Vec3
  centerOfMass: Vec3
  density: number
  speedOfSound: number
}

/** Most push a flat plate gets, as a share of dynamic pressure on its area. */
const FULLY_STALLED = 1.2
const EDGE_DRAG = 0.02
/** Pa. Below this, fins turn less, as they would flap from side to side to no effect. */
const ENOUGH_PRESSURE = 500

/**
 * Push and twist about the centre of mass of one fin turned by `angle`.
 * shortcut: no fin is sheltered by the body or by another fin, upgrade when craft have wings close together
 */
function finLoads({ position, out, normal, forward, span, chord }: Fin, angle: number, { velocity, spin, centerOfMass, density, speedOfSound }: Flow) {
  const arm = vec3Sub(position, centerOfMass)
  const moving = vec3Add(velocity, vec3Cross(spin, arm))
  const speed = Math.hypot(...moving)
  if (!(speed > 0)) return { force: [0, 0, 0] as Vec3, torque: [0, 0, 0] as Vec3 }
  const way = vec3Scale(moving, 1 / speed)
  const face = vec3Add(vec3Scale(normal, Math.cos(angle)), vec3Scale(forward, Math.sin(angle)))
  const ahead = vec3Cross(out, face)
  const [into, along] = [vec3Dot(way, face), vec3Dot(way, ahead)]
  const mach = speed / speedOfSound
  // The body mirrors the fin, which then acts as one twice as wide.
  const aspect = (2 * span) / chord
  const squeeze = Math.sqrt(Math.abs(1 - mach * mach))
  const slope = (2 * Math.PI * aspect) / (2 + Math.sqrt(4 + (aspect * squeeze) ** 2))
  // The second part is the lift of the whirl that rolls up along the edges of a short fin.
  const lift = Math.min(FULLY_STALLED, (mach > 1 ? Math.min(slope, 4 / squeeze) : slope) * Math.abs(into * along) + Math.PI * into * into)
  const pressed = 0.5 * density * speed * speed * span * chord
  const force = vec3Add(vec3Scale(face, -Math.sign(into) * pressed * lift), vec3Scale(way, -pressed * EDGE_DRAG))
  // The push is a quarter from the front edge in slow air, and in the middle beyond the speed of sound or side on.
  const before = along * (chord / 4) * Math.min(1, Math.max(0, (1.2 - mach) / 0.4))
  return { force, torque: vec3Cross(vec3Add(arm, vec3Scale(ahead, before)), force) }
}

/** Push and twist of all fins together, turned by `angles` (radians). */
export function allFins(fins: Fin[], angles: number[], flow: Flow): { force: Vec3; torque: Vec3 } {
  let [force, torque]: Vec3[] = [[0, 0, 0], [0, 0, 0]]
  fins.forEach((fin, i) => {
    const loads = finLoads(fin, angles[i], flow)
    force = vec3Add(force, loads.force)
    torque = vec3Add(torque, loads.torque)
  })
  return { force, torque }
}

/** Radians each fin is to turn to for a twist of `wanted`, or as near to it as they reach. */
export function steerFins(fins: Fin[], wanted: Vec3, flow: Flow): number[] {
  const STEP = 0.01
  // What a radian of each fin does.
  const twists = fins.map((fin): Vec3 => fin.steerRange > 0
    ? vec3Scale(vec3Sub(finLoads(fin, STEP, flow).torque, finLoads(fin, -STEP, flow).torque), 1 / (2 * STEP))
    : [0, 0, 0])
  // The smallest turns that add up to it. The bit added to the diagonal leaves out axes that no fin can turn.
  const squares: Mat3 = [0, 0, 0, 0, 0, 0, 0, 0, 0]
  for (const twist of twists) for (let i = 0; i < 9; i++) squares[i] += twist[Math.floor(i / 3)] * twist[i % 3]
  const bit = 1e-6 * (squares[0] + squares[4] + squares[8])
  for (const i of [0, 4, 8]) squares[i] += bit
  const inverse = mat3Inverse(squares)
  if (!inverse) return fins.map(() => 0)
  const shares = mat3MulVec(inverse, wanted)
  const angles = twists.map((twist) => vec3Dot(twist, shares))
  const reach = Math.min(1, (0.5 * flow.density * vec3Dot(flow.velocity, flow.velocity)) / ENOUGH_PRESSURE)
  const over = Math.max(1, ...angles.map((angle, i) => (fins[i].steerRange > 0 ? Math.abs(angle) / (fins[i].steerRange * reach) : 0)))
  return angles.map((angle, i) => (Number.isFinite(over) ? (angle / over) * fins[i].controlLevel : 0))
}
