import { describe, expect, it } from 'vitest'
import {
  orbitGapIsStale,
  orbitLineStyleForBody,
  predictionTrueAnomalies,
  recomputeInterval,
  shouldRecomputeOrbitPrediction,
  splitOrbitLineSegments,
  usesUniformOrbitLineOpacity,
} from '../orbitPredictionMath'

describe('shouldRecomputeOrbitPrediction', () => {
  const body = { id: 'earth' }
  const curve = { id: 'earth' }
  const last = { time: 100, inputs: [body], curves: [curve] }

  it('recomputes when no prediction has been computed yet', () => {
    expect(shouldRecomputeOrbitPrediction(null, { ...last, time: 120 }, 600)).toBe(true)
  })

  it('waits for the interval even though every sim tick delivers new curves', () => {
    const tick = (time: number) => ({ time, inputs: [body], curves: [{ id: 'earth' }] })
    expect(shouldRecomputeOrbitPrediction(last, tick(699.9), 600)).toBe(false)
    expect(shouldRecomputeOrbitPrediction(last, tick(700), 600)).toBe(true)
  })

  it('recomputes when simulated time rewinds', () => {
    expect(shouldRecomputeOrbitPrediction(last, { ...last, time: 99 }, 600)).toBe(true)
  })

  it('recomputes when an input is replaced', () => {
    expect(shouldRecomputeOrbitPrediction(last, { ...last, time: 101, inputs: [{ id: 'earth' }] }, 600)).toBe(true)
  })

  it('recomputes when a paused scene is restarted with new curves', () => {
    const restarted = { ...last, time: 100.1, curves: [{ id: 'earth' }] }
    expect(shouldRecomputeOrbitPrediction(last, restarted, 600, true)).toBe(true)
    expect(shouldRecomputeOrbitPrediction(last, last, 600, true)).toBe(false)
  })

  it('uses uniform material opacity instead of per-vertex opacity', () => {
    expect(usesUniformOrbitLineOpacity()).toBe(true)
  })
})

describe('recomputeInterval', () => {
  it('stretches with time warp so lines are not rebuilt every tick', () => {
    expect(recomputeInterval(5, 1)).toBe(5)
    expect(recomputeInterval(5, 10000)).toBe(2500)
  })
})

describe('orbitGapIsStale', () => {
  it('follows a body that has visibly moved out of the gap in its line', () => {
    expect(orbitGapIsStale({ moved: 300, bodyRadius: 1000, movedPx: 50 })).toBe(true)
  })

  it('ignores movement within the gap margin or too small to see', () => {
    expect(orbitGapIsStale({ moved: 100, bodyRadius: 1000, movedPx: 50 })).toBe(false)
    expect(orbitGapIsStale({ moved: 300, bodyRadius: 1000, movedPx: 0.5 })).toBe(false)
  })
})

describe('orbitLineStyleForBody', () => {
  it('uses orbit-specific colors instead of planet render colors', () => {
    expect(orbitLineStyleForBody('earth', 'earth')).toEqual({ color: '#214bb3', lineWidth: 3, opacity: 1 })
    expect(orbitLineStyleForBody('mars', 'mars').color).toBe('#d75a32')
  })

  it('de-emphasizes non-focused body orbits', () => {
    expect(orbitLineStyleForBody('mars', 'earth')).toEqual({ color: '#6b2d19', lineWidth: 2, opacity: 1 })
  })
})

describe('predictionTrueAnomalies', () => {
  it('adds extra samples within 10 degrees of the body anomaly', () => {
    const currentAnomaly = Math.PI
    const anomalies = predictionTrueAnomalies(currentAnomaly, 36, Math.PI / 18, 24)
    const nearby = anomalies.filter(
      (theta) => Math.abs(theta - currentAnomaly) <= Math.PI / 18 + 1e-9,
    )

    expect(nearby.length).toBeGreaterThan(3)
  })
})

describe('splitOrbitLineSegments', () => {
  it('opens a gap where an orbit line would pass through its body mesh', () => {
    const segments = splitOrbitLineSegments([
      [-3, 0, 0],
      [-1, 0, 0],
      [0, 0, 0],
      [1, 0, 0],
      [3, 0, 0],
    ], [0, 0, 0], 1.1)

    expect(segments).toEqual([
      [[-3, 0, 0], [-1.1, 0, 0]],
      [[1.1, 0, 0], [3, 0, 0]],
    ])
  })

  it('clips to the body boundary instead of dropping sparse orbit samples', () => {
    const segments = splitOrbitLineSegments([
      [-100, 0, 0],
      [0, 0, 0],
      [100, 0, 0],
    ], [0, 0, 0], 1)

    expect(segments).toEqual([
      [[-100, 0, 0], [-1, 0, 0]],
      [[1, 0, 0], [100, 0, 0]],
    ])
  })

  it('opens a gap for sparse outside-to-outside chords that cross through the body mesh', () => {
    const segments = splitOrbitLineSegments([
      [-3, 0, 0],
      [3, 0, 0],
    ], [0, 0, 0], 1)

    expect(segments).toEqual([
      [[-3, 0, 0], [-1, 0, 0]],
      [[1, 0, 0], [3, 0, 0]],
    ])
  })

  it('keeps uninterrupted orbit lines away from the body mesh', () => {
    const points: [number, number, number][] = [
      [3, 0, 0],
      [4, 0, 0],
      [5, 0, 0],
    ]

    expect(splitOrbitLineSegments(points, [0, 0, 0], 1)).toEqual([points])
  })
})
