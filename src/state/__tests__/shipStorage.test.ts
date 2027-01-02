import { expect, it } from 'vitest'
import { SHIPS } from '../../data/__fixtures__/craftOf'
import { BUILT_IN_SHIPS, deleteShip, loadShip, saveShip, savedShips, shipId } from '../shipStorage'

function memory() {
  const kept = new Map<string, string>()
  return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) }
}

it('keeps ships by name, and replaces only the one of the same name', () => {
  const store = memory()
  saveShip({ ...SHIPS.mercury, name: 'Big One!' }, store)
  saveShip({ ...SHIPS['moon-lander'], name: 'Other' }, store)
  saveShip({ ...SHIPS['moon-lander'], name: 'big one' }, store)
  expect(Object.keys(savedShips(store))).toEqual(['big-one', 'other'])
  expect(loadShip('big-one', store)?.parts).toEqual(SHIPS['moon-lander'].parts)
  deleteShip('other', store)
  expect(loadShip('other', store)).toBeUndefined()
  expect(loadShip('constructor', store)).toBeUndefined()
  expect(shipId('  !! ')).toBe('')
})

it('does not save over ships it cannot read', () => {
  const store = memory()
  saveShip(SHIPS.mercury, store)
  store.setItem('workshop:ships:v1', '{broken')
  expect(() => saveShip(SHIPS.mercury, store)).toThrow()
  expect(store.getItem('workshop:ships:v1')).toBe('{broken')
})

it('offers every ship that comes with the game', () => {
  expect([...BUILT_IN_SHIPS].sort()).toEqual(Object.keys(SHIPS).sort())
})
