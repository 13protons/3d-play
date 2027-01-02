import { useSyncExternalStore } from 'react'

const FINGER = '(pointer: coarse)'

function onChange(changed: () => void) {
  const media = matchMedia(FINGER)
  media.addEventListener('change', changed)
  return () => media.removeEventListener('change', changed)
}

/** True where a finger is the main pointer, so there are no keys to fly with. */
export function useTouch(): boolean {
  return useSyncExternalStore(onChange, () => matchMedia(FINGER).matches, () => false)
}
