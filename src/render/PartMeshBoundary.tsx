import { Component, type ReactNode } from 'react'

interface Props {
  /** Only for the log line — the consumer keys the boundary on this. */
  meshId: string
  fallback: ReactNode
  children: ReactNode
}

interface State {
  failed: boolean
}

/**
 * Degrades a failed baked-mesh load to its primitive fallback.
 *
 * `useGLTF` throws when a .glb is missing or corrupt, and a Suspense boundary
 * catches loading, not errors — without this the thrown error propagates out of
 * the R3F tree, unmounts CanvasImpl, and the whole vehicle view (HUD included)
 * goes black.
 *
 * Consumers MUST key this on meshId: useGLTF caches failures, so a boundary
 * that reset on every render would retry-loop against the same bad URL.
 */
export class PartMeshBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    // Once per mounted boundary, not per frame. Two parts sharing a meshId each log, by design.
    console.warn(
      `[parts] baked mesh "${this.props.meshId}" failed to load or render; falling back to its primitive`,
      error,
    )
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}
