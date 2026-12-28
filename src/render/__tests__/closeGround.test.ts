import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerrainTile } from '../../sim/terrain/messages'
import { cancelGround, terrain } from '../../state/terrain'
import { buildInWorker } from '../terrain/buildInWorker'
import { closeGround } from '../terrain/closeGround'

class FakeWorker {
  static all: FakeWorker[] = []
  onmessage?: ((event: { data: unknown }) => void) | null
  onerror?: ((event: { message: string }) => void) | null
  posted: { type?: string; request?: number }[] = []
  running = true
  constructor() { FakeWorker.all.push(this) }
  postMessage(message: object) { this.posted.push(message) }
  terminate() { this.running = false }
}
const running = () => FakeWorker.all.filter((worker) => worker.running)
const tile = {} as TerrainTile
const want = () => terrain().want({
  id: 'view:moon', bodyId: 'moon', eye: [0, 0, 1], path: [], maxErrorRadians: 1, finestWithin: 0, maxTiles: 1, cullBeyondHorizon: true,
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('Worker', FakeWorker)
})
afterEach(() => {
  closeGround()
  FakeWorker.all = []
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('closeGround', () => {
  it('stops both workers, and a view that goes away after it starts none', () => {
    want()
    buildInWorker(tile, 1, () => {})
    expect(running()).toHaveLength(2)
    closeGround()
    cancelGround('view:moon')
    vi.runAllTimers()
    expect(running()).toEqual([])
    expect(FakeWorker.all).toHaveLength(2)
  })

  it('lets the next flight, or a view that stayed, have ground again', () => {
    const lost = vi.fn()
    want()
    buildInWorker(tile, 1, lost)
    closeGround()
    // So that a view that stayed asks again, and does not wait for ever.
    expect(lost).toHaveBeenCalledExactlyOnceWith(null)

    want()
    const done = vi.fn()
    buildInWorker(tile, 1, done)
    const [server, builder] = running()
    expect(server.posted.map(({ type }) => type)).toEqual(['interest'])
    builder.onmessage!({ data: { request: builder.posted[0].request, packed: 'packed' } })
    expect(done).toHaveBeenCalledExactlyOnceWith('packed')
  })
})

describe('buildInWorker', () => {
  it('reports a failure and tries again, waiting longer each time until something is built', () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const done = vi.fn()
    buildInWorker(tile, 1, done)
    for (const wait of [1000, 2000, 4000, 8000, 8000]) {
      running()[0].onerror!({ message: 'broken' })
      vi.advanceTimersByTime(wait - 1)
      expect(running()).toEqual([])
      vi.advanceTimersByTime(1)
      expect(running()[0].posted).toHaveLength(1)
    }
    expect(report).toHaveBeenCalledTimes(5)
    const [worker] = running()
    worker.onmessage!({ data: { request: worker.posted[0].request, packed: 'packed' } })
    expect(done).toHaveBeenCalledOnce()
    worker.onerror!({ message: 'broken' })
    vi.advanceTimersByTime(1000)
    expect(running()).toHaveLength(1)
  })

  it('does not come back after a failure once it is closed', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    buildInWorker(tile, 1, () => {})
    running()[0].onerror!({ message: 'broken' })
    closeGround()
    vi.runAllTimers()
    expect(running()).toEqual([])
  })

  it('hears nothing more from a worker it has given up', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const done = vi.fn()
    buildInWorker(tile, 1, done)
    const [first] = running()
    const reply = { data: { request: first.posted[0].request, packed: 'packed' } }
    first.onerror!({ message: 'broken' })
    first.onerror?.({ message: 'broken again' })
    first.onmessage?.(reply)
    expect(done).not.toHaveBeenCalled()
    vi.runAllTimers()
    const [second, ...others] = running()
    expect(others).toEqual([])
    second.onmessage!(reply)
    expect(done).toHaveBeenCalledExactlyOnceWith('packed')

    closeGround()
    second.onerror?.({ message: 'broken' })
    second.onmessage?.(reply)
    vi.runAllTimers()
    expect(running()).toEqual([])
  })
})
