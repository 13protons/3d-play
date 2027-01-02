import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat } from 'three'

const SIZE = 256
/** Lumps across the picture, and how high they stand. */
const LUMPS = [[3, 1], [7, 0.4], [16, 0.12]] as const

/** Billows that repeat without a seam. Red is how far they bulge, green and blue how they slope across and along, with 0.5 for flat. */
export function drawBillows(): DataTexture {
  const bulge = new Float32Array(SIZE * SIZE)
  LUMPS.forEach(([cells, height], octave) => {
    const middles = Array.from({ length: cells * cells * 2 }, (_, i) => Math.abs(Math.sin((i + 1) * 12.9898 + octave * 78.233) * 43758.5453) % 1)
    for (let row = 0; row < SIZE; row++) for (let column = 0; column < SIZE; column++) {
      // Bent out of line, or it shows that they sit in rows.
      const [a, b] = [(2 * Math.PI * column) / SIZE, (2 * Math.PI * row) / SIZE]
      const x = cells * (column / SIZE + 0.04 * Math.sin(2 * b + octave) + 0.02 * Math.sin(5 * b + 3 * a)) + cells
      const y = cells * (row / SIZE + 0.04 * Math.sin(2 * a + 2 * octave) + 0.02 * Math.sin(5 * a - 3 * b)) + cells
      let close = 0
      for (let j = Math.floor(y) - 1; j <= Math.floor(y) + 1; j++) for (let i = Math.floor(x) - 1; i <= Math.floor(x) + 1; i++) {
        const cell = (((j + cells) % cells) * cells + ((i + cells) % cells)) * 2
        close += Math.exp(-9 * ((x - i - middles[cell]) ** 2 + (y - j - middles[cell + 1]) ** 2))
      }
      // Lumps that meet melt into each other.
      bulge[row * SIZE + column] += height * Math.log(close + 0.02)
    }
  })
  let [low, high] = [Infinity, -Infinity]
  for (const b of bulge) [low, high] = [Math.min(low, b), Math.max(high, b)]
  const at = (column: number, row: number) => (bulge[((row + SIZE) % SIZE) * SIZE + ((column + SIZE) % SIZE)] - low) / (high - low)
  const slope = (rise: number) => Math.min(255, Math.max(0, 127.5 - 127.5 * rise * 12))
  const data = new Uint8Array(SIZE * SIZE * 4)
  for (let row = 0; row < SIZE; row++) for (let column = 0; column < SIZE; column++)
    data.set([255 * at(column, row), slope(at(column + 1, row) - at(column - 1, row)), slope(at(column, row + 1) - at(column, row - 1)), 255], (row * SIZE + column) * 4)
  const picture = new DataTexture(data, SIZE, SIZE, RGBAFormat)
  picture.wrapS = picture.wrapT = RepeatWrapping
  picture.magFilter = LinearFilter
  picture.minFilter = LinearMipmapLinearFilter
  picture.generateMipmaps = true
  picture.needsUpdate = true
  return picture
}
