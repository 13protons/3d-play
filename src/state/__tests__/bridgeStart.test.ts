import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startSim, startSimWithScenario, stopSim } from '../bridge'
import { useTrajectoriesStore } from '../trajectories'
import ascent from '../../../public/data/scenarios/two-stage-ascent.json'
import { SHIPS } from '../../data/__fixtures__/craftOf'

const body = {
  id: 'earth', name: 'Earth', parentId: null,
  physics: { mass: 1, gm: 1, radius: 1, axialTilt: 0, angularVelocity: 0 },
  render: { color: '#fff' },
}
const scenario = {
  bodies: { earth: { position: { sector: [0, 0, 0], local: [0, 0, 0] }, velocity: [0, 0, 0] } },
} as Parameters<typeof startSimWithScenario>[0]

describe('starting the sim', () => {
  let respond: ((data: unknown) => void)[]
  const Worker = vi.fn(function (this: Record<string, unknown>) {
    this.postMessage = vi.fn()
    this.terminate = vi.fn()
  })
  const requestFrame = vi.fn(() => 1)

  beforeEach(() => {
    respond = []
    vi.stubGlobal('fetch', () => new Promise((resolve) => {
      respond.push((data) => resolve({ ok: true, headers: new Headers({ 'content-type': 'application/json' }), json: async () => data }))
    }))
    vi.stubGlobal('Worker', Worker)
    vi.stubGlobal('requestAnimationFrame', requestFrame)
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
  })

  afterEach(() => {
    stopSim()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('creates nothing when stopped while bodies are loading', async () => {
    const started = startSimWithScenario(scenario)
    stopSim()
    respond[0](body)
    expect(await started).toBe(false)
    expect(Worker).not.toHaveBeenCalled()
    expect(requestFrame).not.toHaveBeenCalled()
  })

  it('creates nothing when stopped while the scenario is loading', async () => {
    const started = startSim('any')
    stopSim()
    respond[0](scenario)
    expect(await started).toBe(false)
    expect(respond).toHaveLength(1)
    expect(Worker).not.toHaveBeenCalled()
  })

  it('runs only the newest of two overlapping starts', async () => {
    const first = startSimWithScenario(scenario)
    stopSim({ preserveScene: true })
    const second = startSimWithScenario(scenario)
    respond[1](body)
    expect(await second).toBe(true)
    respond[0](body)
    expect(await first).toBe(false)
    expect(Worker).toHaveBeenCalledTimes(1)
    expect(requestFrame).toHaveBeenCalledTimes(1)
  })

  it('has the craft measured, hands the tables to its physics, and stops both', async () => {
    const started = startSimWithScenario({ ...scenario, vehicles: [{ ...ascent.vehicles[0], parentId: 'earth' }] } as unknown as Parameters<typeof startSimWithScenario>[0])
    respond[0](body)
    await vi.waitFor(() => expect(respond).toHaveLength(2))
    respond[1](SHIPS['two-stage-lifter'])
    const made = (name: string) => Worker.mock.instances[Worker.mock.calls.findIndex(([url]: unknown[]) => String(url).includes(`/${name}/worker`))] as unknown as Record<string, ReturnType<typeof vi.fn>> & { onmessage: (event: { data: unknown }) => void }
    await vi.waitFor(() => expect(made('orbital')?.onmessage).toBeDefined())
    made('orbital').onmessage({ data: { type: 'trajectories', simTime: 0, curves: [{ id: 'earth', parentId: '', p0: [0, 0, 0], v0: [0, 0, 0], t0: 0, p1: [0, 0, 0], v1: [0, 0, 0], t1: 0 }] } })
    // The sizes saved for its parts.
    await vi.waitFor(() => expect(respond.length).toBeGreaterThan(2))
    for (const answer of respond.splice(2)) answer({})
    expect(await started).toBe(true)
    expect(made('aero').postMessage.mock.calls[0][0].parts).toHaveLength(SHIPS['two-stage-lifter'].parts.length)
    const table = new Float32Array(3)
    made('aero').onmessage({ data: { stage: 1, table } })
    expect(made('vehicle').postMessage).toHaveBeenLastCalledWith({ type: 'air-table', id: ascent.vehicles[0].id, stage: 1, table }, [table.buffer])
    stopSim()
    expect(made('aero').terminate).toHaveBeenCalled()
    expect(made('vehicle').terminate).toHaveBeenCalled()
  })

  it('marks the bodies whose manifest describes terrain', async () => {
    for (const terrain of [undefined, {}]) {
      respond = []
      const started = startSimWithScenario(scenario)
      respond[0]({ ...body, terrain })
      await started
      expect(useTrajectoriesStore.getState().bodies.earth.hasTerrain).toBe(terrain !== undefined)
    }
  })
})
