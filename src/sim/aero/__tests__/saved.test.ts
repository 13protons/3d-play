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
  const columns = Array.from({ length: COLUMNS }, (_, column) => found.reduce((sum, value, i) => i % COLUMNS === column ? sum + Math.abs(value) : sum, 0))
  expect({ VERSION, columns: columns.map((sum) => Number(sum.toPrecision(4))) }).toMatchInlineSnapshot(`
    {
      "VERSION": 1,
      "columns": [
        1014,
        946.2,
        2839,
        3262,
        1416,
        1463,
        877.3,
        594.1,
        1782,
        2073,
        606.2,
        1107,
        2067,
        2291,
        6872,
        11490,
        1696,
        3713,
        3645,
        771.5,
        2315,
        1696,
        8649,
        2211,
        2919,
        879.9,
        2640,
        3713,
        2211,
        4779,
      ],
    }
  `)
})
