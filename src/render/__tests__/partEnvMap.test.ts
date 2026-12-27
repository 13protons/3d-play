import { describe, expect, it } from 'vitest'
import {
  PART_ENV_MAP_HEIGHT,
  PART_ENV_MAP_WIDTH,
  partEnvMapPixels,
} from '../partEnvMap'

/** Row-major RGBA byte lookup, row 0 = nadir. */
function pixel(data: Uint8Array, width: number, row: number, column = 0) {
  const i = (row * width + column) * 4
  return [data[i], data[i + 1], data[i + 2], data[i + 3]]
}

function luminance([r, g, b]: number[]): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

describe('partEnvMapPixels', () => {
  it('fills RGBA bytes for the default equirectangular size', () => {
    const data = partEnvMapPixels()
    expect(data.length).toBe(PART_ENV_MAP_WIDTH * PART_ENV_MAP_HEIGHT * 4)
  })

  it('honours an explicit size', () => {
    expect(partEnvMapPixels(8, 4).length).toBe(8 * 4 * 4)
  })

  it('writes only finite bytes in range, fully opaque', () => {
    const data = partEnvMapPixels(8, 4)
    for (let i = 0; i < data.length; i++) {
      expect(Number.isFinite(data[i])).toBe(true)
      expect(data[i]).toBeGreaterThanOrEqual(0)
      expect(data[i]).toBeLessThanOrEqual(255)
    }
    for (let i = 3; i < data.length; i += 4) expect(data[i]).toBe(255)
  })

  it('puts the bright sky above and the dark ground below', () => {
    const width = 8
    const height = 8
    const data = partEnvMapPixels(width, height)
    const nadir = luminance(pixel(data, width, 0))
    const zenith = luminance(pixel(data, width, height - 1))
    expect(zenith).toBeGreaterThan(nadir * 2)
  })

  it('has no hard horizon, which smooth metal would show as a line across the craft', () => {
    const data = partEnvMapPixels()
    for (let row = 1; row < PART_ENV_MAP_HEIGHT; row++) {
      const step = luminance(pixel(data, PART_ENV_MAP_WIDTH, row)) - luminance(pixel(data, PART_ENV_MAP_WIDTH, row - 1))
      expect(Math.abs(step)).toBeLessThan(12)
    }
  })

  it('is rotationally uniform, so vehicle heading cannot swing the reflection', () => {
    const width = 8
    const data = partEnvMapPixels(width, 4)
    for (let row = 0; row < 4; row++) {
      const first = pixel(data, width, row, 0)
      for (let column = 1; column < width; column++) {
        expect(pixel(data, width, row, column)).toEqual(first)
      }
    }
  })
})
