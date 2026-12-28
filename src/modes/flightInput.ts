export type ThrottleDirection = -1 | 0 | 1

export interface FlightKeyEvent {
  key: string
  metaKey?: boolean
  altKey?: boolean
  ctrlKey?: boolean
}

/** Space presses a button focused by keyboard, as everywhere, so it is not a flight key there. */
export function isPressOnButton({ key, target }: { key: string; target: unknown }): boolean {
  return key === ' ' && (target as Partial<Element> | null)?.tagName === 'BUTTON'
}

/**
 * For when the mouse is let go: a clicked button must not keep Space from staging. `:focus-visible` cannot tell
 * such a button apart, as Chrome matches it from the next key on.
 */
export function dropButtonFocus(focused: Pick<HTMLElement, 'tagName' | 'blur'> | null): void {
  if (focused?.tagName === 'BUTTON') focused.blur()
}

export type ThrottlePreset = 'full' | 'cut'

export function throttleDirectionForKeyDown(
  current: ThrottleDirection,
  event: FlightKeyEvent,
): ThrottleDirection {
  if (event.metaKey || event.altKey) return current
  if (event.ctrlKey) return current
  if (event.key === 'z' || event.key === 'Z') return 1
  if (event.key === 'x' || event.key === 'X') return -1
  return current
}

export function throttleDirectionForKeyUp(
  current: ThrottleDirection,
  event: FlightKeyEvent,
): ThrottleDirection {
  if ((event.key === 'z' || event.key === 'Z') && current === 1) return 0
  if ((event.key === 'x' || event.key === 'X') && current === -1) return 0
  return current
}

export function throttlePresetForKeyDown(event: FlightKeyEvent): ThrottlePreset | null {
  if (event.metaKey || event.altKey || !event.ctrlKey) return null
  if (event.key === 'z' || event.key === 'Z') return 'full'
  if (event.key === 'x' || event.key === 'X') return 'cut'
  return null
}
