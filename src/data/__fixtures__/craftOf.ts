import { assembleShip, type Ship } from '../ship'

export const SHIPS = Object.fromEntries(
  Object.entries(import.meta.glob<Ship>('../../../public/data/ships/*.json', { eager: true, import: 'default' })).map(([path, ship]) => [path.split('/').at(-1)!.replace('.json', ''), ship]),
)

/** A mission's craft with its ship put together, as the game starts it. */
export function craftOf<V extends { ship: string }>({ vehicles: [vehicle] }: { vehicles: V[] }) {
  return { ...vehicle, ...assembleShip(SHIPS[vehicle.ship]) }
}
