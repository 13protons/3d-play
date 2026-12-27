import { describe, expect, it } from 'vitest'
import { Euler, Vector3 } from 'three'
import { bodySurfaceOrientationEuler } from '../../../render/rotation'
import { fromBodyFixed, toBodyFixed } from '../bodyFrame'
import type { Vec3 } from '../cube'

describe('body-fixed frame', () => {
  it('matches the rotation the renderer applies', () => {
    const spin = { rotationPhase: 0.5238, angularVelocity: 2.662e-6, axialTilt: 178.46 }
    const local: Vec3 = [1_000_000, 200_000, -300_000]
    const drawn = new Vector3(...local).applyEuler(new Euler(...bodySurfaceOrientationEuler({ ...spin, simTime: 86_400 })))
    fromBodyFixed(local, spin, 86_400).forEach((value, axis) => expect(value).toBeCloseTo(drawn.getComponent(axis), 3))
    toBodyFixed(fromBodyFixed(local, spin, 86_400), spin, 86_400).forEach((value, axis) => expect(value).toBeCloseTo(local[axis], 5))
  })
})
