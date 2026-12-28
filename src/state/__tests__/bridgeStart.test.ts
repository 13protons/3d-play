import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startSim, startSimWithScenario, stopSim } from '../bridge'
import { useTrajectoriesStore } from '../trajectories'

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
