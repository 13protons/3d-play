/** The ships a player has built, kept by the browser, and those that come with the game. */
import type { Ship } from '../data/ship'
import type { Store } from './scenarioStorage'

const STORAGE_KEY = 'workshop:ships:v1'

export const BUILT_IN_SHIPS = ['mercury', 'kit-first-stage', 'two-stage-lifter', 'moon-lander', 'finned-rocket']

/** One entry per name; names that differ only in case or punctuation are the same. */
export function shipId(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
}

/** Throws if what is kept cannot be read, so that saving never replaces it with less. */
export function savedShips(store: Store = localStorage): Record<string, Ship> {
  return JSON.parse(store.getItem(STORAGE_KEY) ?? '{}') as Record<string, Ship>
}

export function loadShip(id: string, store?: Store): Ship | undefined {
  const ships = savedShips(store)
  return Object.hasOwn(ships, id) ? ships[id] : undefined
}

/** Replaces the one of the same name. Throws when the browser has no room or keeps nothing. */
export function saveShip(ship: Ship, store: Store = localStorage): void {
  store.setItem(STORAGE_KEY, JSON.stringify({ ...savedShips(store), [shipId(ship.name)]: ship }))
}

export function deleteShip(id: string, store: Store = localStorage): void {
  const ships = savedShips(store)
  delete ships[id]
  store.setItem(STORAGE_KEY, JSON.stringify(ships))
}

export async function loadBuiltInShip(id: string): Promise<Ship> {
  const resp = await fetch(`/data/ships/${id}.json`)
  if (!resp.ok) throw new Error(`Failed to load ship: ${id} (${resp.status})`)
  return await resp.json() as Ship
}
