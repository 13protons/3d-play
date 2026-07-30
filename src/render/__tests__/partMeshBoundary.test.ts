import { describe, expect, it } from 'vitest'
import { PartMeshBoundary } from '../PartMeshBoundary'

describe('PartMeshBoundary', () => {
  it('flips to the failed state when a child throws', () => {
    expect(PartMeshBoundary.getDerivedStateFromError()).toEqual({ failed: true })
  })

  it('starts un-failed so the baked mesh gets a chance to load', () => {
    // The boundary is keyed on meshId by its consumer, so a fresh instance per
    // meshId must begin by rendering children, not the fallback.
    const instance = new PartMeshBoundary({ meshId: 'booster', fallback: null, children: null })
    expect(instance.state.failed).toBe(false)
  })
})
