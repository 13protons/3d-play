import { uniform } from 'three/tsl'
import type { Node } from 'three/webgpu'

/**
 * A number that each mesh keeps for itself, in its `userData`. So all of a kind share one material, and the graphics
 * card's program for it is not made again for each new one, which takes long enough to see.
 */
export const ownNumber = (name: string) => uniform(0).onObjectUpdate(({ object }) => (object?.userData[name] as number | undefined) ?? 0) as unknown as Node<'float'>
