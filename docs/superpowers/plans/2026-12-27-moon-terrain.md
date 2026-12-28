# Moon Terrain (Stage 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Moon gets real mountains and craters that look right from orbit to touchdown, and landings use the same ground that is drawn.

**Architecture:** A terrain server in its own worker turns layered cube-face maps plus generated craters into height tiles. A thin client on the main thread asks for tiles by position and predicted path, draws them, and relays contact tiles to the vehicle worker. Everything crosses the boundary as plain messages in body-fixed metres.

**Tech Stack:** TypeScript 5.9, three 0.183 (WebGPU/TSL), React Three Fiber 9, Zustand, Vite 8 workers, Vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-27-planetary-terrain-design.md`

## Global Constraints

- `src/sim/terrain/` imports nothing from three.js, React, `src/render/` or `src/state/`. The server knows nothing of time, orbits, rotation, vehicles or rendering.
- Positions across the boundary are body-fixed metres from the body's centre. Heights are metres above the body's reference radius (Moon: 1,737,000 m).
- The same tile key always means the same bytes. A tile waits for its map chunks and is never made from a coarser guess.
- Physics never calls the generator and never guesses. If needed ground is missing, the sim clock waits, checked before the orbital worker is told to advance.
- Do not lower render quality. Bodies other than the Moon keep today's look and their sphere contact in this stage.
- Terrain work on the main thread: under 1 ms typical, 3 ms worst. Empty cache to full detail at the craft: within 1 s. On a direct 2.5 km/s impact course, finest contact ground at least 5 s before contact.
- Warp for a craft in flight: at most 10x within 10 km of the body's highest ground.
- Ground steeper than 15° is a failed landing.
- Height over ground is shown below 15 km, straight down, with no beam, tilt or dropout.
- Downloaded NASA files stay out of git. Only converted output is committed.

## Fixed numbers

| Name | Value |
|---|---|
| Tile grid | 33×33 points (32 segments) plus a one-point border: 35×35 stored |
| Levels | minimum 2, maximum 16 (Moon: 41.6 m tiles, 1.3 m between points) |
| Map layers | 256 (one file, always loaded), 512 and 1024 samples per face, in 256-sample chunks |
| Generated craters | diameters 8192 m halving to 8 m (11 sizes) |
| View interest | error 1.5 px, `finestWithin` 150 m, 400 tiles |
| Contact interest | `finestWithin` 20 m, 200 tiles |
| Look-ahead | `max(20, 3 × warp)` sim-seconds, 64 steps |
| Client cache | 1200 tiles |

## Files

| File | Responsibility |
|---|---|
| `src/sim/terrain/cube.ts` | Cube faces, the evened mapping, tile ids and keys |
| `src/sim/terrain/bodyFrame.ts` | World to body-fixed rotation, without three.js |
| `src/sim/terrain/mapLayers.ts` | Decode and sample layered height maps |
| `src/sim/terrain/craters.ts` | Generated craters |
| `src/sim/terrain/ground.ts` | `height(direction, smallestFeature)`: maps plus craters |
| `src/sim/terrain/tile.ts` | Build one tile |
| `src/sim/terrain/select.ts` | Which tiles answer an interest |
| `src/sim/terrain/messages.ts` | Request, reply and tile types |
| `src/sim/terrain/server.ts`, `worker.ts` | The server, and its worker shell |
| `src/sim/terrain/client.ts` | Held tiles, interests, which tiles to draw |
| `src/sim/terrain/contact.ts` | Height, normal and sweep against held tiles |
| `src/sim/terrain/path.ts` | Short timed flight prediction |
| `src/state/terrain.ts` | The app's one client and worker |
| `src/render/terrain/tileMesh.ts` | Tile to mesh |
| `scripts/moon-maps/buildMoonMaps.mjs` | NASA map to chunk files |

Deleted in Task 9: `src/render/terrain/{tileCache,tileSelection,tileGeometry,types,tileId}.ts` as far as nothing else uses them. `generateTerrainTile` stays for the far-away sphere. `src/sim/terrain.ts` and its test are deleted in Task 4 (no production users).

## Review Focus

1. **Landing in ground below the reference sphere** (much of the near side is 1–3 km below it): it lands on the visible ground, not on an invisible ball. Pinned in Task 11.
2. **Skimming a ridge at orbital speed:** it hits the ridge and never passes through it. Pinned in Task 10.
3. **Slow or failed map download during a descent:** time waits with a message, then continues without a jump. Pinned in Task 12.
4. **Leaving the mission, restarting, or crossing from Earth to the Moon while tiles are arriving:** old replies are ignored and nothing from the old run remains. Pinned in Tasks 7 and 12.
5. **Taking off again, including after staging:** it leaves the ground cleanly, with no re-grab and no jump. Pinned in Task 11.

---

### Task 1: Even cube mapping and body-fixed frame

**Files:**
- Create: `src/sim/terrain/cube.ts`, `src/sim/terrain/bodyFrame.ts`
- Modify: `src/render/terrain/generatedTileSource.ts`, `tileSelection.ts`, `tileId.ts`, `types.ts` (import from `cube.ts` instead of defining)
- Test: `src/sim/terrain/__tests__/cube.test.ts`, `bodyFrame.test.ts`

**Interfaces — Produces:**
```ts
// cube.ts
type Vec3 = [number, number, number]
type CubeFace = 'px' | 'nx' | 'py' | 'ny' | 'pz' | 'nz'
const CUBE_FACES: CubeFace[]
interface TileId { bodyId: string; face: CubeFace; lod: number; x: number; y: number }
faceToDirection(face: CubeFace, u: number, v: number): Vec3      // u, v in [-1, 1], may run slightly past
directionToFace(direction: Vec3): { face: CubeFace; u: number; v: number }
tileKey(id: TileId, version: string): string                     // `${bodyId}@${version}:${face}:${lod}:${x}:${y}`
tileChildren(id: TileId): TileId[]
tileParent(id: TileId): TileId | null
tileAt(bodyId: string, direction: Vec3, lod: number): TileId
tileEdgeMeters(radius: number, lod: number): number              // (π/2) · radius / 2^lod
// bodyFrame.ts
interface BodySpin { rotationPhase: number; angularVelocity: number; axialTilt: number }  // tilt in degrees
toBodyFixed(vector: Vec3, spin: BodySpin, time: number): Vec3
fromBodyFixed(vector: Vec3, spin: BodySpin, time: number): Vec3
```

- [ ] **Step 1: Record today's performance.** With the dev server's perf logger, note frame time and terrain time in three places in `moon-landing`: craft view in Earth orbit, Moon filling the map view, and 5 km over the Moon. Save them in this file under "Baseline".
- [ ] **Step 2: Write the failing tests**
```ts
it('round-trips every face, including edges and poles', () => {
  for (const face of CUBE_FACES) for (const u of [-0.99, -0.3, 0, 0.7, 0.99]) for (const v of [-0.99, 0, 0.5, 0.99]) {
    const back = directionToFace(faceToDirection(face, u, v))
    expect(back.face).toBe(face)
    expect(back.u).toBeCloseTo(u, 12); expect(back.v).toBeCloseTo(v, 12)
  }
  expect(directionToFace([0, 1, 0])).toMatchObject({ face: 'py', u: 0, v: 0 })
})
it('keeps cells close to equal in area', () => {
  // cell areas on a 64×64 grid over one face: max / min
  expect(areaRatio('px', 64)).toBeLessThan(1.5)
})
it('matches the rotation the renderer applies', () => {
  const spin = { rotationPhase: 0.5238, angularVelocity: 2.662e-6, axialTilt: 178.46 }
  const local: Vec3 = [1_000_000, 200_000, -300_000]
  const drawn = new Vector3(...local).applyEuler(new Euler(...bodySurfaceOrientationEuler({ ...spin, simTime: 86_400 })))
  fromBodyFixed(local, spin, 86_400).forEach((value, axis) => expect(value).toBeCloseTo(drawn.getComponent(axis), 3))
  toBodyFixed(fromBodyFixed(local, spin, 86_400), spin, 86_400).forEach((value, axis) => expect(value).toBeCloseTo(local[axis], 5))
})
```
- [ ] **Step 3: Run** `npx vitest run src/sim/terrain` — expect FAIL, modules not found.
- [ ] **Step 4: Implement.** `faceToDirection` applies `tan(u · π/4)` and `tan(v · π/4)` before today's face axes; `directionToFace` undoes it with `atan(...) · 4/π`. Rotation order is `Rz(tilt) · Ry(phase + ω·t)`.
- [ ] **Step 5: Run** `npx vitest run src/sim/terrain src/render` and `npm run typecheck` — expect PASS. Update old render tests only where they pin the uneven spacing.
- [ ] **Step 6: Commit** `refactor: share an evened cube mapping between sim and renderer`

### Task 2: Turn the Moon the right way and give it its real face

**Files:**
- Modify: `public/data/bodies/moon/manifest.json`, all five files in `public/data/scenarios/`
- Create: `public/data/bodies/moon/textures/surface.jpg`; delete `surface.png`
- Test: `src/data/__tests__/moonOrientation.test.ts`

**Interfaces — Consumes:** `toBodyFixed`.

- [ ] **Step 1: Write the failing test**
```ts
it.each(scenarios)('%s: the near side faces Earth, and still does two weeks later', (_name, scenario) => {
  const { toEarth, orbitNormal } = moonGeometry(scenario) // app frame; converts jpl-ecliptic scenarios
  expect(directionToLongitude(toBodyFixed(toEarth, moonSpin(scenario), 0))).toBeCloseTo(0, 1)      // degrees
  expect(dot(rotationAxisFromAxialTilt(moonManifest.physics.axialTilt), orbitNormal)).toBeGreaterThan(0.99)
})
```
- [ ] **Step 2: Run** `npx vitest run src/data` — expect FAIL.
- [ ] **Step 3: Set the values.** `axialTilt` 178.46. The Moon's `rotationPhase`: 1.1558 in `full-solar-system`, 0.5238 in the other four. Leave `angularVelocity`.
- [ ] **Step 4: Replace the picture.** Convert NASA's `lroc_color_poles_4k.tif` (https://svs.gsfc.nasa.gov/4720) to a 4096×2048 JPEG at quality 85, about 3 MB, and point `render.texture` at it. Record the source in `public/data/bodies/moon/README.md`.
- [ ] **Step 5: Run** `npx vitest run` — expect PASS. In the browser, the map view from Earth shows the familiar dark seas on the side facing Earth, not mirrored: Mare Crisium is on the east limb.
- [ ] **Step 6: Commit** `fix: turn the Moon to keep its near side toward Earth and use its real colours`

### Task 3: Layered height maps

**Files:**
- Create: `src/sim/terrain/mapLayers.ts`, `scripts/moon-maps/buildMoonMaps.mjs`, `public/data/bodies/moon/terrain/` (output)
- Modify: `package.json` (`build:moon`), `public/data/bodies/moon/README.md`
- Test: `src/sim/terrain/__tests__/mapLayers.test.ts`

**Interfaces — Produces:**
```ts
interface MapIndex { version: string; lowest: number; highest: number
  layers: { samplesPerFace: number; chunks: 'all' | string[] }[] }     // chunk name: `${face}-${cx}-${cy}`
type LoadBytes = (path: string) => Promise<ArrayBuffer>
encodeChunk(samples: Int16Array): Uint8Array                            // before compression
decodeChunk(bytes: Uint8Array): Int16Array
class MapLayers {
  static open(root: string, load: LoadBytes): Promise<MapLayers>        // index and base layer
  readonly index: MapIndex
  /** Loads the chunks a tile needs. Resolves at once if they are held. */
  prepare(id: TileId, smallestFeature: number): Promise<void>
  /** Throws if a needed chunk was not prepared. */
  height(direction: Vec3, smallestFeature: number): number
  range(id: TileId): { min: number; max: number }                        // bounds of the map layers inside the tile
}
```

Format decisions:
- Samples sit on grid lines (`u = i / N · 2 − 1`, `i = 0..N`), so neighbouring faces share edge samples exactly. A chunk stores 259×259 signed 16-bit metres: its 257 points plus one more on every side, taken at coordinates just past the edge.
- Encoding: difference from the previous sample in the row, zigzag, all high bytes then all low bytes, then `deflate`. The browser decodes with `DecompressionStream`.
- Layer 512 and 1024 hold the difference from the interpolated layers below. An absent chunk means zero.
- Sampling is Catmull-Rom in both directions. It passes through its samples, so the two sides of a face edge agree exactly. Its overshoot is at most `0.28125 × (max − min)` of the 16 samples; `range` includes that.
- Layer `k` is used when `smallestFeature` is below twice the sample spacing of layer `k − 1`.

- [ ] **Step 1: Write the failing tests** on small synthetic maps (`samplesPerFace` 8 and 16)
```ts
it('restores a chunk exactly', () => expect(decodeChunk(encodeChunk(samples))).toEqual(samples))
it('has no step across face edges or at the poles', ...)      // both sides of 200 edge points, 1e-9 apart: |Δh| < 1e-3
it('is unchanged by a sharper layer outside its coverage, and has no step at its border', ...)
it('never leaves its stated range', ...)                       // 5000 random directions inside 50 tiles
it('refuses to answer from a chunk that is not loaded', () => expect(() => layers.height(d, 10)).toThrow())
```
- [ ] **Step 2: Run** `npx vitest run src/sim/terrain` — expect FAIL.
- [ ] **Step 3: Implement `mapLayers.ts`.**
- [ ] **Step 4: Implement the build script.** `node scripts/moon-maps/buildMoonMaps.mjs <ldem_16_uint.tif> <output folder>`. The input is 5760×2880, uncompressed little-endian 16-bit, longitude 0 in the centre, from `https://assets.science.nasa.gov/content/dam/science/cds/svs/a000000/a004700/a004720/ldem_16_uint.tif` (the shorter `svs.gsfc.nasa.gov/vis` address returns a JPEG preview, so reject any file that is not a TIFF of that size). Height is `value / 2 − 10000 + 400`. Longitude 0 is body-fixed +X and east is toward −Z. Average the source over each sample's area.
- [ ] **Step 5: Check the built map** in the same script, which exits with an error if any fails: Mare Crisium (17° N, 59° E) is below −2500 m; the south polar basin (53° S, 169° W) is below −5500 m; 5.4° N, 158.6° W is above 9000 m, and its mirror at 158.6° E is below 5000 m.
- [ ] **Step 6: Run** the tests — expect PASS. The output folder is about 10 MB.
- [ ] **Step 7: Commit** `feat: add layered Moon height maps`

### Task 4: The ground function

**Files:**
- Create: `src/sim/terrain/craters.ts`, `src/sim/terrain/ground.ts`
- Delete: `src/sim/terrain.ts`, `src/sim/__tests__/terrain.test.ts`
- Modify: `public/data/bodies/moon/manifest.json`: `"terrain": { "seed": 1, "maps": "/data/bodies/moon/terrain", "craters": { "largest": 8192, "smallest": 8 } }`
- Test: `src/sim/terrain/__tests__/ground.test.ts`

**Interfaces — Produces:**
```ts
craterHeight(point: Vec3, radius: number, seed: number, diameter: number): number   // one size of crater
interface Ground {
  bodyId: string; version: string; radius: number; lowest: number; highest: number
  prepare(id: TileId, smallestFeature: number): Promise<void>
  height(direction: Vec3, smallestFeature: number): number
  /** Most that detail finer than smallestFeature can add or remove. */
  detailBound(smallestFeature: number): number
  range(id: TileId): { min: number; max: number }        // true bounds, all detail included
}
openGround(bodyId: string, manifest: BodyManifest, load: LoadBytes): Promise<Ground>
```
`version` joins the map version, the seed and a `GENERATOR_VERSION` constant. A body with no `terrain` entry gets height 0 and bounds 0. If the base map cannot be read, the Moon uses craters alone and logs an error.

Crater recipe for one size `D`: split space into cubes of side `1.5·D`. An integer hash of the cube, `D` and the seed decides whether it holds a crater (60%), its radius `ρ` in `[D/4, D/2]`, its wear `w = 0.1 + 0.5·h³` and its centre, offset by at most `0.75·D − 1.5·ρ` so it never leaves its cube. With `s` the centre's distance from the sphere, skip if `s > 0.8·ρ`; otherwise use `ρ' = √(ρ² − s²)` and `t = distance along the ground / ρ'`. Depth is `d = 0.4·ρ'·w` and rim is `r = d/4`. Height is `−d + (d + r)·t²` for `t < 1`, `r·(1 − smoothstep(0, 1, (t − 1)/0.5))` for `1 ≤ t < 1.5`, else 0. So no crater adds or removes more than `0.12·D`. Use a size when `D ≥ 2 × smallestFeature`. Use no `Math.sin` in the hash: results must match on every machine.

- [ ] **Step 1: Write the failing tests**
```ts
it('gives the same height every time, whatever was asked before', ...)
it('has no steps', ...)                            // 2000 random points, 1 mm apart: |Δh| < 5 mm
it('changes by no more than detailBound when finer detail is added', ...)   // smallestFeature 4096 → 4
it('stays inside range() for a tile at its finest', ...)
it('leaves most ground landable', ...)             // 2000 points, slope over ±2 m: at least 60% under 15°
it('falls back to craters and reports when the base map is missing', ...)
```
- [ ] **Step 2: Run** — expect FAIL. **Step 3: Implement.** **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit** `feat: add the Moon's ground function`

### Task 5: Build one tile

**Files:** Create `src/sim/terrain/tile.ts`, `src/sim/terrain/messages.ts`. Test `src/sim/terrain/__tests__/tile.test.ts`.

**Interfaces — Produces:**
```ts
// messages.ts
interface TerrainTile {
  key: string; id: TileId
  heights: Float32Array        // 35 × 35, row by row, including the one-point border
  parentHeights: Float32Array  // 35 × 35, the parent's drawn triangles at the same points
  materials: Uint8Array        // 35 × 35, all 0 until stage 2
  minHeight: number; maxHeight: number
  heightError: number          // metres this tile may be off the finest ground
  parentError: number          // the parent tile's heightError
}
// tile.ts
const TILE_SEGMENTS = 32; const TILE_STRIDE = 35
pointSpacing(radius: number, lod: number): number     // tileEdgeMeters / 32
buildTile(ground: Ground, id: TileId, parent: TerrainTile | null): TerrainTile    // chunks already prepared; null only at level 0
gridHeight(heights: Float32Array, column: number, row: number): number  // on the drawn triangles, fractional
```
Decisions: `smallestFeature` is `2 × pointSpacing`. `parentHeights` is read off the parent tile's triangles; its border reaches far enough. `heightError` is `max|heights − parentHeights| / 2 + spacing² / 8R`; the last term is the sphere's own curve. `parentError` is copied from the parent, so a tile blends out at exactly the distance where selection would merge it. `gridHeight` uses the same split as today's index order: corners a, c, b then b, c, d.

- [ ] **Step 1: Write the failing tests**
```ts
it('agrees with its neighbours along shared edges, across faces too', ...)     // |Δ| < 1e-3 m
it('gives the parent surface exactly, on the parent’s own triangles', ...)
it('states a ceiling no descendant exceeds', ...)          // 20 tiles, 2 levels down
it('builds in reasonable time', ...)                       // log the mean of 50 finest tiles; fail above 15 ms
```
- [ ] **Steps 2–4: Run (FAIL), implement, run (PASS).**
- [ ] **Step 5: Commit** `feat: build terrain tiles`

### Task 6: Choose tiles

**Files:** Create `src/sim/terrain/select.ts`. Test `src/sim/terrain/__tests__/select.test.ts`.

**Interfaces — Produces:**
```ts
// messages.ts
interface TerrainInterest {
  id: string; revision: number; bodyId: string; eye: Vec3
  path: { position: Vec3; secondsAhead: number }[]
  maxErrorRadians: number; finestWithin: number; maxTiles: number
  cullBeyondHorizon: boolean   // true for the view, false for contact
}
// select.ts
interface Selection { cover: TileId[]; missing: TileId[] }   // missing: most urgent first
selectTiles(interest: TerrainInterest, body: { radius: number; lowest: number; highest: number },
  held: (id: TileId) => { heightError: number; minHeight: number; maxHeight: number } | undefined): Selection
```
Decisions:
- Start from level 2. Split a held tile when `heightError / distance > maxErrorRadians`, or when it is closer than `finestWithin` to the eye or to any **segment** between path points. Distance is to the tile's volume, using its height range. A tile not yet held cannot be split; it goes in `missing`, and selection runs again when it arrives. This is what makes loading coarse to fine.
- Order `missing` by level first, then by the soonest `secondsAhead` at which it is needed.
- Over `maxTiles`, multiply `maxErrorRadians` by 1.5 and select again. The `finestWithin` rule drops last.
- The horizon test uses `lowest` for the globe and `highest` for the tile, so mountain tops past the horizon stay.

- [ ] **Step 1: Write the failing tests**
```ts
it('covers every direction the eye can see exactly once', ...)
it('uses fewer tiles on a plain than on a crater rim at the same distance', ...)
it('reaches level 16 all along an impact path, not only at its sampled points', ...)
it('stays coarse on a fast flyby at 50 km', ...)                 // no level 16
it('keeps a complete cover when over budget', ...)
it('keeps a 5 km mountain that stands past the horizon', ...)
```
- [ ] **Steps 2–4: Run (FAIL), implement, run (PASS).**
- [ ] **Step 5: Commit** `feat: choose terrain tiles by height error and flight path`

### Task 7: Server, client and the boundary

**Files:** Create `src/sim/terrain/server.ts`, `worker.ts`, `client.ts`, `src/state/terrain.ts`. Test `src/sim/terrain/__tests__/boundary.test.ts`.

**Interfaces — Produces:**
```ts
// messages.ts
type TerrainRequest =
  | { type: 'describe'; bodyId: string }
  | { type: 'interest'; interest: TerrainInterest }
  | { type: 'cancel'; id: string }
  | { type: 'dropped'; keys: string[] }
type TerrainReply =
  | { type: 'body'; bodyId: string; version: string; radius: number; lowest: number; highest: number }
  | { type: 'cover'; id: string; revision: number; tiles: string[]; maxErrorRadians: number }   // the value used, after any budget change
  | { type: 'tile'; tile: TerrainTile }
  | { type: 'error'; bodyId: string; message: string }
interface TerrainTransport { post(request: TerrainRequest): void; onReply(handler: (reply: TerrainReply) => void): void; close(): void }
// server.ts
class TerrainServer {
  constructor(load: LoadBytes, reply: (reply: TerrainReply) => void)
  receive(request: TerrainRequest): void
  /** Builds at most one tile. False when there is nothing to do. */
  step(): Promise<boolean>
}
// client.ts
class TerrainClient {
  constructor(connect: () => TerrainTransport)
  describe(bodyId: string): Promise<{ radius: number; lowest: number; highest: number }>
  want(interest: Omit<TerrainInterest, 'revision'>): void       // sends at most 5 times a second, latest wins
  cancel(id: string): void
  drawable(id: string): TerrainTile[]                            // complete and without overlap
  under(bodyId: string, direction: Vec3): TerrainTile | undefined // finest held
  onTile(listener: (tile: TerrainTile) => void): () => void
  readonly error: string | null
  close(): void
}
// state/terrain.ts
terrain(): TerrainClient      // created on first use
closeTerrain(): void
```
Decisions: the server builds parents before children and rebuilds a parent it no longer holds. `drawable` takes each covered tile if held, else its nearest held ancestor, and leaves out anything under a chosen ancestor. The worker yields to its message queue between tiles. A failed chunk is retried after 1, 2, 4, then every 8 seconds, with an `error` reply on the first failure. If the worker dies, the client keeps its tiles, reconnects and resends its interests. The client drops least recently covered tiles past 1200 and sends `dropped`.

- [ ] **Step 1: Write the test transport:** every message goes through `JSON` with typed arrays converted and rebuilt, is delayed 0–200 ms with a seeded random, and can arrive out of order.
- [ ] **Step 2: Write the failing tests over it**
```ts
it('ends with the finest ground under the craft', ...)
it('never leaves a hole in what it draws, at any moment on the way', ...)
it('ignores a cover for an older revision', ...)
it('sends a tile once, and again after it was dropped', ...)
it('gives identical bytes for a key from two servers asked in different orders', ...)
it('keeps drawing and recovers when the worker dies', ...)
it('reports a failed chunk, keeps the parent, then finishes when the chunk loads', ...)
it('sends nothing more for a cancelled interest', ...)
```
- [ ] **Steps 3–5: Run (FAIL), implement, run (PASS).** Check `npx vite build` emits the terrain worker.
- [ ] **Step 6: Commit** `feat: add the terrain server and client`

### Task 8: Tile meshes and Moon light

**Files:** Create `src/render/terrain/tileMesh.ts`. Modify `src/render/BodyMaterial.tsx`. Test `src/render/__tests__/tileMesh.test.ts`.

**Interfaces — Produces:**
```ts
tileMeshData(tile: TerrainTile, radius: number): { origin: Vec3; attributes: Record<string, Float32Array>; }
sharedTileIndex(): BufferAttribute                     // 32 × 32 cells and the skirt
airlessBrightness(sunCosine: number, viewCosine: number): number   // same formula as the shader
buildPlanetMaterial(body, map, rim, relief?: boolean)
```
Decisions:
- Attributes: `position` (from the tile's origin), `up`, `parentDrop` (metres to the parent surface), `normal`, `parentNormal`, `uv` with today's longitude seam fix. Normals come from the stored border, so neighbours match. Skirt depth is `parentError + spacing`.
- Blend: fully own height up to 70% of the distance where the parent takes over (`parentError / maxErrorRadians`, using the cover's value), fully parent by 95%. Within `finestWithin` of the craft it is always own height. The per-tile distance is a uniform set by `onObjectUpdate`, so all tiles share one material.
- Eclipse shading keeps using `up`, not the slope normal.
- A body with no `atmosphereRender` uses `0.5 · 2·μ₀/(μ₀ + μ) + 0.5·μ₀` with `μ₀` the sun and `μ` the view cosine on the slope normal, both clamped to 0–1, times `smoothstep(−0.05, 0.02)` of the sun over `up`. In this stage that applies to the Moon only. The far-away sphere uses the same curve, so switching does not change brightness.

- [ ] **Step 1: Write the failing tests**
```ts
it('puts vertices where the ground is', ...)            // origin + position = direction × (radius + height), within 1 mm
it('has matching normals on both sides of a tile edge', ...)
it('sits on the parent surface when fully blended', ...)
it('is dark at night, full under the sun, and shows a 10° slope at noon', () => {
  expect(airlessBrightness(0, 1)).toBe(0)
  expect(airlessBrightness(1, 1)).toBeCloseTo(1, 6)
  expect(airlessBrightness(Math.cos(0.6), 1)).toBeGreaterThan(airlessBrightness(Math.cos(0.77), 1) * 1.05)
})
```
- [ ] **Steps 2–4: Run (FAIL), implement, run (PASS).**
- [ ] **Step 5: Commit** `feat: draw terrain tiles with slope lighting`

### Task 9: Use it in both views

**Files:** Rewrite `src/render/terrain/PlanetTerrainTiles.tsx`. Modify `terrainLodPolicy.ts`, `terrainRenderData.ts`, `src/render/Body.tsx`, `src/render/VehicleScene.tsx`, `src/render/surfacePatch.ts`. Delete the replaced files. Update `src/render/__tests__/terrainTiles.test.ts`, `cameraClamp.test.ts`.

**Interfaces — Consumes:** `terrain()`, `drawable`, `under`, `tileMeshData`, `toBodyFixed`, `gridHeight`.

Decisions: `useFrame` sends the interest `view:<bodyId>` and adds or removes meshes directly on the group, with no React state. At most 4 new meshes a frame. The far-away sphere stays until level 2 is complete. Terrain shows when the body's radius is at least 4% of half the screen height, in both views; the 1.2-radius and 0.02-radius limits go. The camera is kept 5 m above the ground under it. Every solid body goes through this path; those without a `terrain` entry are flat and keep their material.

- [ ] **Step 1: Write the failing tests**
```ts
it('shows Moon terrain in craft view from 350 km and from 5000 km', ...)
it('keeps the camera above ground that is 3 km below the reference sphere without lifting it 3 km', ...)
```
- [ ] **Step 2: Run (FAIL), implement, run (PASS).** Then `npm run check`.
- [ ] **Step 3: Check in the browser**, craft view and map view: 5000 km, 350 km, 50 km, 5 km, 200 m and on the ground. Look for cracks, popping, a seam at a cube edge, both poles, a grid pattern in the craters, and the sunrise line. Launch from Earth and compare with the baseline screenshots.
- [ ] **Step 4: Measure** against the baseline. If terrain work passes 1 ms typical or 3 ms worst, stop and report before continuing.
- [ ] **Step 5: Commit** `feat: show Moon terrain in both views`

### Task 10: Contact against tiles

**Files:** Create `src/sim/terrain/contact.ts`. Test `src/sim/terrain/__tests__/contact.test.ts`.

**Interfaces — Produces:**
```ts
class HeldGround {
  constructor(bodyId: string, radius: number, lowest: number, highest: number)
  add(tile: TerrainTile): void
  /** Forget tiles farther than this from a body-fixed point. */
  keepWithin(point: Vec3, distance: number): void
  height(direction: Vec3): number | null                       // finest held tile
  normal(direction: Vec3): Vec3 | null                         // slope over ±2 m, body-fixed
  /** 'clear': cannot touch. 'held': finest ground is here. 'missing': wait. */
  ready(from: Vec3, to: Vec3, clearance: number): 'clear' | 'held' | 'missing'
  sweep(from: Vec3, to: Vec3, clearance: number): { t: number; point: Vec3; normal: Vec3 } | null
}
```
Decision: skip any part of the path above the tile's `maxHeight + clearance`; step the rest at a quarter of the point spacing and halve onto the crossing. Mark it `shortcut: may miss a corner thinner than 0.3 m, upgrade with legs in stage 4`.

- [ ] **Step 1: Write the failing tests**
```ts
it('returns the height of the drawn triangle, with the body turned', ...)      // against tileMeshData, within 1 cm
it.each([1, 50, 2500, 12_000])('finds the ground at %i m/s straight down', ...) // 0.1 s steps
it('hits a ridge it would clear at both ends of the step', ...)
it('says missing when low over ground it only holds coarsely, clear when above its ceiling', ...)
it('handles ground below the reference sphere', ...)
```
- [ ] **Steps 2–4: Run (FAIL), implement, run (PASS).**
- [ ] **Step 5: Commit** `feat: check contact against terrain tiles`

### Task 11: Land on it

**Files:** Modify `src/sim/vehicle/worker.ts`, `surfaceContact.ts`, `src/sim/types.ts`, `src/state/bridge.ts` (init message only). Test `src/sim/__tests__/vehicle-worker-terrain.test.ts`.

**Interfaces — Produces**, on `VehicleWorkerInbound`:
```ts
// init gains
bodyGround?: [id: string, rotationPhase: number, axialTilt: number, lowest: number, highest: number][]
groundTiles?: TerrainTile[]
// new message
{ type: 'ground'; tiles: TerrainTile[] }
```
Decisions:
- A body with `highest === lowest` keeps today's sphere contact, untouched.
- With relief, the step's path is turned into the body-fixed frame at each end and swept. Speed limits stay `LANDING_SPEED_THRESHOLD`, measured along and across the real ground normal. Moving away from the ground is never a contact.
- Touching down on more than 15° is a crash. Otherwise the craft's centre rests at `point + normal × groundClearance`, stored body-fixed, and it turns to match the slope over 1 second. Parked craft are placed from that stored point, not from a sphere.
- Staging changes the clearance, so recompute the rest point from the ground point.
- A start on or below the ground is placed on it. The same goes for a start at the reference radius marked as landed.

- [ ] **Step 1: Write the failing tests**
```ts
it('lands on ground 2 km below the reference sphere at the drawn height', ...)
it('crashes on the same ground at 50 m/s', ...)
it('crashes on a 20° slope, settles on a 10° one', ...)
it('stays on its spot for a day at 1000x warp', ...)           // body-fixed drift < 1 cm
it('takes off again, also after staging, without a jump over 0.5 m or a second contact', ...)
it('starts a landed scenario on the terrain', ...)
it('leaves Earth launches exactly as they were', ...)          // same final state as before the change
```
- [ ] **Steps 2–4: Run (FAIL), implement, run (PASS)** with the whole suite.
- [ ] **Step 5: Commit** `feat: land on Moon terrain`

### Task 12: Look ahead, relay tiles, wait if needed

**Files:** Create `src/sim/terrain/path.ts`. Modify `src/state/bridge.ts`, `src/state/trajectories.ts`, `src/sim/warp.ts`. Tests: `src/sim/terrain/__tests__/path.test.ts`, `src/state/__tests__/bridgeTerrain.test.ts`, `src/sim/__tests__/warp.test.ts`.

**Interfaces — Produces:**
```ts
predictPath(input: { position: Vec3; velocity: Vec3; acceleration: Vec3; gm: number; spin: BodySpin
  time: number; seconds: number; steps: number; stopRadius: number }): { position: Vec3; secondsAhead: number }[]
maxWarpRate(altitude: number, descentSpeed: number, inFlight: boolean, highestGround?: number): number  // default 0
// trajectories store
waitingForTerrain: boolean
```
Decisions:
- `position`, `velocity` and `acceleration` (current thrust) are relative to the body and not rotating. Results are body-fixed at each point's own time. It stops at `radius + lowest`.
- Each loop, before telling the orbital worker to advance, check `ready` from now to the target time plus 1 second. On `missing`, do not advance, set `waitingForTerrain`, and freeze the store's read-side clock as pause does, so nothing drawn runs ahead. The editor's single step waits the same way.
- Tiles for the `contact` interest are posted to the vehicle worker before the `advance` that needs them. After a reference-body change, contact moves to the new body.
- `stopSim` cancels the interests, clears `waitingForTerrain` and clears `pendingVehicleTarget`, which today survives into the next run.
- A new first row in `WARP_LIMITS`: 10 km above `highestGround`, 10x.

- [ ] **Step 1: Write the failing tests**
```ts
it('predicts a fall to within 1 m after 20 s, and continues below the reference radius', ...)
it('limits warp to 10x within 10 km of the highest ground, and slows in time on a 2.5 km/s fall', ...)
it('holds the clock while ground is missing, tells no worker to advance, then continues without a jump', ...)
it('does not wait in orbit or on Earth', ...)
it('leaves nothing behind when stopped while waiting', ...)
it('moves contact to the Moon at the crossing', ...)
it('has the finest contact ground 5 s before a 2.5 km/s impact', ...)   // real server, delayed transport
```
- [ ] **Steps 2–4: Run (FAIL), implement, run (PASS)** with the whole suite.
- [ ] **Step 5: Commit** `feat: load ground ahead of the craft and wait when it is late`

### Task 13: Readings

**Files:** Modify `src/ui/flightReadout.ts`, `src/ui/HUD.tsx`, `src/ui/Navball.tsx`. Test `src/ui/__tests__/flightReadout.test.ts`.

**Interfaces:** `computeFlightReadout` gains `groundHeight?: number | null` and returns `heightOverGround: number | null`. `Navball.tsx` exports `bottomShelfRows(rows: FlightTelemetryRow[], orbit: OrbitSummary | undefined, surfaceState: SurfaceState): FlightTelemetryRow[]`.

Decision: vertical speed is already computed (`VERT`) but cut off by `rows.slice(0, 2)`. Show it as a third reading beside velocity while flying with `orbit.kind === 'impacting'`, the same test as the impact icon. It is signed: negative is descending. Velocity stays.

- [ ] **Step 1: Write the failing tests**
```ts
it('shows GROUND below 15 km and ALT above', ...)          // rows[0].label
it('measures from the ground, not the reference sphere', ...)   // altitude −1900, ground −2000 → 100 m
it('keeps ALT when no ground is loaded', ...)
it('keeps ALT over a flat body with no terrain', ...)
it('adds VERT beside VEL on a suborbital path, negative when descending', ...)
it('leaves VERT out in a stable orbit, on an escape path and when landed', ...)
```
- [ ] **Step 2: Run (FAIL), implement, run (PASS).** Height comes from `terrain().under(...)`, straight down from the craft's centre, less its ground clearance when landed. Show `LOADING TERRAIN` where the warp-limit note sits while `waitingForTerrain` is set.
- [ ] **Step 3: Look at it** in `/_test/hud` (switch "Orbit kind" to impacting; the shelf must not crowd or shift the navball) and in a descent.
- [ ] **Step 4: Commit** `feat: show height over ground and descent rate`

### Task 14: Fly it and measure

- [x] **Step 1:** Fly `moon-landing` by script in the browser: orbit, descent, landing, takeoff, then a 2.5 km/s impact, then a low pass at 1.7 km/s. Record frame time, terrain time, tile count, time from empty to full detail, and any clock waits.
- [x] **Step 2:** Compare with the baseline and every target under Global Constraints. Write the results in this file. Report misses; do not tune quality down to meet them.
- [x] **Step 3:** Run `npm run check` and `npx vite build`.
- [x] **Step 4:** Update `docs/todo.md`: tick relief, leave legs and tipping, and add "Earth launches run against every orbit's direction; settle in stage 2".
- [x] **Step 5: Commit** `docs: record Moon terrain results`

## Baseline

Measured 2026-12-27 on commit 54f7c35, before any terrain code changed. Dev server (`vite`, not a production build), headed Chrome, window 1470x773 CSS px at device pixel ratio 2, WebGPU, warp 1x.

| Place | fps | Worst frame, median / max (ms) | Terrain ms per frame | Terrain burst: median / p99 / worst (ms) |
|---|---|---|---|---|
| Craft view, Earth orbit (250 km) | 60.0 | 17.9 / 21.5 | 0.27 | 0.26 / 1.57 / 6.87 |
| Map view, Moon filling the screen | 60.0 | 17.8 / 17.9 | 0.05 | 0.14 / 1.10 / 3.00 |
| Craft view, 5 km over the Moon | 60.0 | 17.8 / 17.9 | 0.66 | 0.35 / 1.81 / 2.56 |

How:
- Frame time: the perf logger (`PerfLogger.tsx`), 11 one-second samples after 8 s of settling. Frames are vsync-capped at 60 Hz, so only a slowdown below that will show. "Worst frame" is each sample's `maxMs`. Its `draws` and `tris` read 0 in this pipeline, so they are not recorded.
- Terrain time: the logger does not measure it. A separate 10 s Chrome CPU profile (100 us sampling) counted the samples with a `src/render/terrain/` function on the stack (tile selection, generation, merge, rebuild). GPU upload of the rebuilt mesh inside three.js is not included. A "burst" is an unbroken run of such samples.
- Earth orbit: `moon-landing` as loaded, craft view, default camera.
- Moon map: `moon-landing`, map view following the Moon, camera 2.1 radii from its centre toward the Sun.
- 5 km over the Moon: `moon-landing` with the scenario response rewritten in the browser so the craft starts in a circular orbit 5 km above the Moon's sunward point (moving +z relative to the Moon), craft view, default camera.
- Screenshots: `baseline-{earth-orbit,moon-map,moon-5km,earth-launch}.png` in `.superpowers/sdd/2026-12-27-moon-terrain/`. Earth launch is `two-stage-ascent` on the pad, craft view.

## Results

Measured 2026-12-28 on commit 68b4f67. Dev server, headless Chrome, 1470x773 CSS px at device pixel ratio 2, WebGPU, load average 2 to 3.5. The craft was flown by script from rewritten starts of `moon-orbit`. The code had clocks added in a copy.

| Target | Measured | |
|---|---|---|
| Contact where the ground is drawn | touchdown 0.02 m over the drawn triangles, on a 4° slope 1,728 m below the reference radius | met |
| GROUND agrees with the drawn ground | 0 m at rest; within 1.6 m on the way down from 400 m, 1.0 m below 50 m (it shows whole metres, about 30 times a second) | met |
| Empty to full detail at the craft within 1 s | 0.66 to 0.68 s, 3 tries, landed, map files from the local server; the whole view 2.3 s | met |
| 2.5 km/s impact: finest contact ground 5 s ahead | 29.8 s at 1x; 27 s of flight, 2.7 s of real time, at 10x | met |
| Terrain on the main thread, under 1 ms typical | 0.49 to 0.90 ms a frame landed, at 5 km, on impact and passing at 1 km; 1.4 to 1.5 ms passing at 60 to 300 m | **missed on low, fast passes** |
| Terrain on the main thread, 3 ms worst | single bursts of 7.0 ms (impact), 3.2 ms (low pass) and 3.0 ms (just after loading); all bursts within 16.7 ms add up to 5.3 ms at worst | **missed** |
| No clock waits | none in the impacts and the passes; one of 50 ms at a start | |
| Warp at most 10x near the ground | 10x was asked for and kept down to the ground; no higher rate was tried | not measured |

Flights, 60 frames a second in all of them:

| Flight | Terrain ms per frame | Worst burst, ms | Longest frame, ms | Tiles drawn, median | Tiles received |
|---|---|---|---|---|---|
| Landed, looking around | 0.49 | 0.84 | 84 | 599 | 822 with the landing |
| Impact at 2.5 km/s, 1x | 0.54 | 7.03 | 62 | 598 | 1,720 |
| Impact at 2.5 km/s, 10x | 0.67 | 1.24 | 52 | 587 | 1,580 |
| Pass at 1.7 km/s, 990 to 1,150 m up | 0.90 | 3.01 | 115 | 599 | 2,143 in 16 s |
| Pass at 1.7 km/s, 155 to 300 m up | 1.47 | 3.23 | 101 | 521 | 4,430 in 16 s |
| Pass at 1.7 km/s, 65 to 215 m up | 1.39 | 1.54 | 82 | 319 | 3,963 in 16 s |

Against the baseline, same places, 8 s each:

| Place | Longest frame, ms: before / now | Terrain ms per frame: before / now | Worst burst, ms: before / now |
|---|---|---|---|
| Craft view, Earth orbit | 21.5 / 18.2 | 0.27 / 0.04 | 6.87 / 0.27 |
| Map view, Moon | 17.9 / 18.1 | 0.05 / 0.07 | 3.00 / 0.92 |
| Craft view, 5 km over the Moon | 17.9 / 18.2 | 0.66 / 0.68 | 2.56 / 1.38 |

- A burst is an unbroken run of terrain samples, as in the baseline, which counted `src/render/terrain/` alone. Now `src/sim/terrain/`, `state/terrain.ts` and `state/contactGround.ts` count too. Upload to the graphics card is in neither.
- Each flight has 1 or 2 frames over 50 ms. Screenshots, starting the profiler and reading the records stall the page too, so they may be the cause; they were not traced. The cause of the 7.0 ms burst was not recorded. On the low passes the most time goes to `parentKey` and `cover` in `client.ts`.
- By the clock, looking ahead and checking for ground took 0.1 to 0.2 ms a frame at the median and 1.1 ms at worst, first frames included. The vehicle worker's forgetting took 0.5 ms at worst with 570 tiles held; 16 s passes do not fill it.
- On the lowest pass the drawn ground was within 0.6 m of the contact ground in 99% of frames, 1.4 m at worst.
- Headless Chrome ran at 60 frames a second, the game's own limit, so room above that is unknown. Nothing here says how a slower machine, a headed window, or loading over a real network does.

**Fair landings.** 20,000 random places on the real Moon, finest ground, touching down at 2 m/s straight down: 11.6% fail by the 15° rule. Steeper than 15° over ±2 m: 12.8%; over ±5 m: 11.8%; over ±10 m: 10.9%. Of all places, 1.9% look fair over ±10 m and still fail (0.7% over ±5 m). Where the ground is under 5° over ±10 m, 0.2% fail; under 10°, 0.6%.

**Bug found.** In the frame after a crash the craft is drawn far from the ground: 63 m and 33 m off at 1x, 592 m at 10x, and GROUND showed -32 m. `evaluateCurve` (`src/sim/curves.ts`) runs on past the curve's end, and this curve goes from full speed to rest. In the one flight where the next frame was checked, it was right again.
