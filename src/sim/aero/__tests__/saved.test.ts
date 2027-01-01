import { afterEach, expect, it, vi } from 'vitest'
import { measure } from '../measure'
import { savedOr, VERSION } from '../saved'
import { COLUMNS, VIEWS } from '../table'

/** As much of the browser's cache as is used. */
function fakeCache() {
  const kept = new Map<string, Response>()
  const cache = {
    match: async (key: string) => kept.get(key)?.clone(),
    put: async (key: string, value: Response) => { kept.set(key, value) },
    keys: async () => [...kept.keys()],
    delete: async (key: string) => kept.delete(key),
  }
  vi.stubGlobal('caches', { open: async () => cache })
  return { kept, cache }
}
afterEach(() => vi.unstubAllGlobals())

const shape = (size: number) => Float32Array.from([0, 0, 0, size, 0, 0, 0, size, 1])
const table = () => new Float32Array(VIEWS.length * COLUMNS).fill(1.5)

it('measures a shape once, and another shape anew', async () => {
  fakeCache()
  const measuring = vi.fn(async () => table())
  await savedOr(shape(1), measuring)
  expect(await savedOr(shape(1), measuring)).toEqual(table())
  expect(measuring).toHaveBeenCalledTimes(1)
  await savedOr(shape(2), measuring)
  expect(measuring).toHaveBeenCalledTimes(2)
})

it('measures again if what was saved is not a whole table', async () => {
  const { kept } = fakeCache()
  await savedOr(shape(1), async () => table())
  kept.set([...kept.keys()][0], new Response(new Float32Array(3)))
  expect(await savedOr(shape(1), async () => table())).toEqual(table())
})

it('keeps the newest 100', async () => {
  const { kept } = fakeCache()
  for (let size = 1; size <= 102; size++) await savedOr(shape(size), async () => table())
  expect(kept.size).toBe(100)
  const measuring = vi.fn(async () => table())
  await savedOr(shape(102), measuring)
  expect(measuring).not.toHaveBeenCalled()
})

it('still measures without storage, or with storage that is full', async () => {
  expect(await savedOr(shape(1), async () => table())).toEqual(table())
  const { cache } = fakeCache()
  cache.put = async () => { throw new Error('full') }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(await savedOr(shape(1), async () => table())).toEqual(table())
})

// If this fails because measuring changed on purpose, raise VERSION too, or old tables stay in use.
it('has a new version when a shape measures differently', () => {
  const found = measure(Float32Array.from([0, 0, 0, 2, 0, 0, 0, 3, 1, 0, 0, 0, 0, 3, 1, -1, 0, 2]), 0.1)
  // Weighted by place, or a changed sign or order would pass.
  const columns = Array.from({ length: COLUMNS }, (_, column) => found.reduce((sum, value, i) => i % COLUMNS === column ? sum + value * (i % 101) : sum, 0))
  expect({ VERSION, columns: columns.map((sum) => Number(sum.toPrecision(4))) }).toMatchInlineSnapshot(`
    {
      "VERSION": 4,
      "columns": [
        1602,
        -817.1,
        2057,
        2253,
        217.1,
        -1447,
        -1247,
        757.1,
        -2264,
        -3021,
        -785,
        2132,
        -103200,
        115100,
        -344800,
        -577300,
        23380,
        188600,
        -185600,
        -29430,
        88530,
        25610,
        -433000,
        102100,
        146300,
        -44150,
        132500,
        185800,
        101700,
        -235700,
        2774,
        -791.5,
        -1751,
        261.8,
      ],
    }
  `)
})
