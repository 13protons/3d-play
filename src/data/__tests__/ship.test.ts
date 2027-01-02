import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { SHIPS } from '../__fixtures__/craftOf'
import { assembleShip, type ShipPart } from '../ship'

const scenarios = import.meta.glob<{ vehicles?: { ship?: string }[] }>('../../../public/data/scenarios/*.json', { eager: true, import: 'default' })
const tank: ShipPart = { id: 'tank', part: 'short-tank' }
const assemble = (...parts: ShipPart[]) => assembleShip({ format: 1, name: 'Test', parts })
const fin = (change: Partial<ShipPart>): ShipPart => ({ id: 'fin', part: 'fin', on: 'tank', at: 'side', by: 'root', ...change })

describe('ship files', () => {
  it('exist for every mission that names one', () => {
    for (const { vehicles = [] } of Object.values(scenarios)) for (const { ship } of vehicles) if (ship) expect(SHIPS).toHaveProperty(ship)
  })

  it('leave weight and full tanks to the parts', () => {
    expect(assembleShip(SHIPS.mercury)).toMatchObject({ resources: { dryMass: 9200, fuelMass: 107_800 } })
    expect(assemble({ ...tank, fuel: 0 }).resources).toEqual({ dryMass: 350, fuelMass: 0 })
  })

  it.each([0, 90, 180, 270])('puts a fin on the wall at %i degrees, the right way up', (angle) => {
    const { localPosition, localRotation } = assemble(tank, fin({ angle, height: -0.5 })).parts[1]
    const out = new Vector3(Math.cos(angle * Math.PI / 180), Math.sin(angle * Math.PI / 180), 0)
    // Half its span of 2 m outside the wall.
    expect(new Vector3(...localPosition).distanceTo(out.clone().multiplyScalar(1.95).setZ(-0.5))).toBeCloseTo(0, 9)
    const turn = new Quaternion(...localRotation)
    expect(new Vector3(1, 0, 0).applyQuaternion(turn).distanceTo(out)).toBeCloseTo(0, 9)
    expect(new Vector3(0, 0, 1).applyQuaternion(turn).z).toBeCloseTo(1, 9)
  })

  it('turns a part about its joint, which stays closed', () => {
    const { localPosition, localRotation } = assemble(tank, { id: 'top', part: 'short-tank', on: 'tank', at: 'top', by: 'top', turn: 90 }).parts[1]
    const turn = new Quaternion(...localRotation)
    expect(new Vector3(0, 0, 1.25).applyQuaternion(turn).add(new Vector3(...localPosition)).distanceTo(new Vector3(0, 0, 1.25))).toBeCloseTo(0, 9)
    const straight = new Quaternion(...assemble(tank, { id: 'top', part: 'short-tank', on: 'tank', at: 'top', by: 'top' }).parts[1].localRotation)
    expect(turn.angleTo(straight)).toBeCloseTo(Math.PI / 2, 9)
  })

  const ENGINE: ShipPart = { id: 'engine', part: 'upper-engine', on: 'tank', at: 'bottom', by: 'top' }
  const stagesOf = (...parts: ShipPart[]) => Object.fromEntries(assemble(...parts).parts.map(({ instanceId, stage, lights, cuts }) => [instanceId, { stage, lights, cuts }]))

  it('drop the sections farthest from the crew first, whichever part the ship was built from', () => {
    const fromTheTank = stagesOf(tank, ENGINE,
      { id: 'ring', part: 'decoupler-ring', on: 'tank', at: 'top', by: 'bottom' },
      { id: 'pod', part: 'crew-pod', on: 'ring', at: 'top', by: 'bottom' })
    expect(fromTheTank).toMatchObject({ pod: { stage: 1 }, ring: { stage: 0, cuts: 0 }, tank: { stage: 0 }, engine: { stage: 0, lights: 0 } })
  })

  it('can light an engine before what is below it drops, or after', () => {
    const { parts } = SHIPS.mercury
    const withChoice = (id: string, choice: Partial<ShipPart>) => stagesOf(...parts.map((part) => part.id === id ? { ...part, ...choice } : part))
    expect(withChoice('upper-engine', {})).toMatchObject({ 'upper-engine': { stage: 1, lights: 1 }, 'booster-engine': { stage: 0, lights: 0 }, interstage: { cuts: 0 } })
    expect(withChoice('upper-engine', { lights: 0 })['upper-engine']).toMatchObject({ stage: 1, lights: 0 })
    // Cut above while the first stage is still on, both go at once.
    expect(withChoice('decoupler', { cuts: 0 })).toMatchObject({ pod: { stage: 1 }, 'tank-1': { stage: 0 }, 'booster-engine': { stage: 0 }, interstage: { cuts: undefined } })
  })

  it('light a section on the nose in its own turn, not on the pad', () => {
    const { parts } = SHIPS.mercury
    const tower = stagesOf(...parts, { id: 'ring', part: 'decoupler-ring', on: 'pod', at: 'top', by: 'bottom' },
      { id: 'tower', part: 'upper-engine', on: 'ring', at: 'top', by: 'top' })
    expect(tower).toMatchObject({ 'booster-engine': { lights: 0 }, tower: { stage: 1, lights: 1 }, 'upper-engine': { stage: 1, lights: 1 } })
  })

  it('cut a joint when one of its two decouplers asks, not when the other would by itself', () => {
    const lower: ShipPart[] = [{ id: 'ring', part: 'decoupler-ring', on: 'capsule', at: 'bottom', by: 'top', cuts: 1 }, { ...tank, on: 'ring', at: 'bottom', by: 'top' }]
    expect(stagesOf({ id: 'capsule', part: 'capsule' }, ...lower)).toMatchObject({ capsule: { stage: 2 }, ring: { stage: 1, cuts: 1 }, tank: { stage: 1 } })
  })

  it('say what is wrong with them', () => {
    expect(() => assembleShip({ format: 2, name: 'Test', parts: [tank] })).toThrow('format 2')
    expect(() => assemble({ ...tank, part: 'warp-drive' })).toThrow('warp-drive')
    expect(() => assemble(tank, tank)).toThrow('two parts called "tank"')
    expect(() => assemble()).toThrow('no parts')
    expect(() => assemble({ ...tank, lights: -1 })).toThrow('not a whole number')
    expect(() => assemble(fin({}), tank)).toThrow('not listed before it')
    expect(() => assemble(tank, fin({ on: undefined }))).toThrow('not listed before it')
    expect(() => assemble(tank, fin({ at: 'nose' }))).toThrow('no face called "nose"')
    expect(() => assemble(tank, fin({ by: 'tip' }))).toThrow('no face called "tip"')
  })
})
