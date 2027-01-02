import { useLayoutEffect } from 'react'
import { loads } from './loads'

/** The `Suspense` fallback of what the loading screen waits for. */
export function Loading() {
  useLayoutEffect(() => {
    loads.waiting++
    return () => void loads.waiting--
  }, [])
  return null
}
