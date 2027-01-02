/** The cloud that stands around a craft near the speed of sound, where the air cools as it bends around a shoulder. */
import { DoubleSide } from 'three'
import { MeshBasicNodeMaterial } from 'three/webgpu'
import { cameraPosition, cos, modelWorldMatrix, mx_noise_float, select, sin, time, uniform, uv, varying, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { VehicleControlMeta } from '../state/trajectories'
import type { PartRender } from '../sim/vehicle/parts'
import { glowing, OVER_HAZE } from './overHaze'
import type { Vec3 } from '../sim/vehicle/mat3'

/** Share of the shell that is its cone; the rest is the flat back, where the shock ends the cloud. */
const CONE = 0.7

const ramp = (from: number, to: number, x: number) => Math.min(1, Math.max(0, (x - from) / (to - from)))

/** Where a craft stops getting wider, from the nose down, but for its very tail: metres along it, and the radius there. */
export function shoulders(parts: readonly { position: Vec3; render: PartRender }[]): { z: number; radius: number }[] {
  const found: { z: number; radius: number }[] = []
  let widest = 0
  const stacked = parts.filter(({ position: [x, y], render }) => render.shape !== 'box' && Math.hypot(x, y) < 0.1)
  const half = (render: PartRender) => (render.length ?? 1) / 2
  for (const { position, render } of stacked.sort((a, b) => b.position[2] + half(b.render) - a.position[2] - half(a.render))) {
    const { radius = 1 } = render
    if (radius <= widest * 1.1) continue
    widest = radius
    // A cone is widest at its lower end.
    found.push({ z: position[2] + (render.shape === 'cone' ? -1 : 1) * half(render), radius })
  }
  const tail = Math.min(...stacked.map(({ position, render }) => position[2] - half(render)))
  return found.filter(({ z }) => z > tail + 0.1)
}

/**
 * How dense the cloud is, 0 to 1, and how far back it reaches, in radii.
 * shortcut: all thick air is taken to be moist, read the moisture once the weather has one
 */
export function cloudOf({ mach = 0, pressureRatio = 0, windAngle = 0 }: Pick<VehicleControlMeta, 'mach' | 'pressureRatio' | 'windAngle'>) {
  const near = ramp(0.8, 0.94, mach) * (1 - ramp(1.02, 1.12, mach))
  return { density: near * ramp(0.1, 0.3, pressureRatio) * (1 - ramp(0.3, 0.6, windAngle)), reach: 1.5 + 3 * ramp(0.8, 1.1, mach) }
}

/** For `TUBE`, scaled to the radius of the shoulder, with the tail along -Z. */
export function buildCone() {
  const u = { density: uniform(0), reach: uniform(1), sunlight: uniform(0) }
  const around = uv().x.mul(2 * Math.PI)
  const along = uv().y
  const s = along.div(CONE).min(1)
  const back = along.sub(CONE).div(1 - CONE).max(0)
  const flare = s.pow(0.7).mul(0.9)
  const r = flare.add(1.02).sub(back.mul(0.9))
  const place = vec3(cos(around).mul(r), sin(around).mul(r), s.mul(u.reach).negate())
  const outward = select(along.greaterThan(CONE), vec3(0, 0, -1), vec3(cos(around), sin(around), 0.25))
  const facing = varying(modelWorldMatrix.mul(vec4(outward, 0)).xyz).normalize().dot(varying(cameraPosition.sub(modelWorldMatrix.mul(vec4(place, 1)).xyz)).normalize()).abs()

  // Wisps drawn out along the flow, and the whole cloud coming and going.
  // Worked out at the corners, which are closer together than the waves of the noise: up close each pixel cost too much.
  const wisps = varying(mx_noise_float(vec3(cos(around).mul(1.8), sin(around).mul(1.8), s.mul(2).add(time.mul(7)))).mul(0.55).add(0.8).max(0))
  const gusts = varying(mx_noise_float(vec3(time.mul(2.5), cos(around).mul(0.7), sin(around).mul(0.7))).mul(0.6).add(0.9))
  // The back is ragged: where the wisps are thin the cloud ends sooner.
  const end = wisps.mul(0.12).add(0.8)
  const grown = varying(s).smoothstep(0, 0.6).mul(varying(s).smoothstep(end, end.add(0.08)).oneMinus().max(varying(back).greaterThan(0).select(0.12, 0))).mul(varying(back).oneMinus())
  const cloud = grown.mul(facing.smoothstep(0, 0.9)).mul(wisps).mul(gusts).mul(u.density).max(0) as unknown as Node<'float'>

  const material = new MeshBasicNodeMaterial({ ...OVER_HAZE, side: DoubleSide, forceSinglePass: true })
  material.positionNode = place
  material.colorNode = glowing(vec3(1, 1, 1).mul(cloud).mul(u.sunlight) as unknown as Node<'vec3'>)
  return {
    material,
    update(controls: VehicleControlMeta, sunlight: number): boolean {
      const { density, reach } = cloudOf(controls)
      u.density.value = density
      u.reach.value = reach
      u.sunlight.value = sunlight
      return density > 0
    },
  }
}
