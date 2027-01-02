import { useSyncExternalStore } from 'react'

/** Size in px of the round buttons around the navball where they are pressed by finger. */
export const TOUCH_DIAMETER = 36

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
