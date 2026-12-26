# Vehicle-View Atmosphere Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Make the lookup-texture atmosphere the only sky in the vehicle view, for Earth, Mars and Venus.

**Architecture:** Two textures baked per planet and two computed per frame feed one combining step in `RenderPipeline`. Flames render in their own pass and are added after it. Planet numbers live in `public/data/bodies/<id>/atmosphere.json`.

**Tech Stack:** three 0.183 WebGPU/TSL with WGSL functions, React Three Fiber 9, Vitest 4.

**Spec:** `docs/superpowers/specs/2026-12-25-atmosphere-lut-design.md`

## Global Constraints

- At most 1.5 ms per frame over the old sky at 2592×1500 in every test view. Old: 2.55 (1 km), 1.8 (40 km, low sun), 1.87 (110 km).
- Exposure is 1.2. No `?atmo` or `?exp` switches remain.
- The orbital map's look does not change, so Rayleigh colour *ratios* in the planet files stay as they are.
- Tests are pure logic only; rendering is checked in the browser.
- `npm run check` passes at the end of every task. One commit per task.

## Review Focus

- The craft changes parent body (Earth to Moon): the atmosphere goes away and all stars return. Browser check, Task 5.
- Other planets seen from here keep their blue edge. Browser check, Task 2.
- No WebGPU: the vehicle view still renders, with a black sky. `RenderPipeline` guard, Task 1.
- A planet file with a missing or negative value. Data test, Task 1.
- A coarse tile beside one two levels finer still leaves no gap. Skirt test, Task 3.

---

### Task 1: The new sky is on by default, driven by planet files

**Files:** move `src/spike/atmosphereLut.ts` to `src/render/sky/atmosphere.ts`; modify `src/state/trajectories.ts`, `src/render/RenderPipeline.tsx`, `src/render/Vessel.tsx`, the three `atmosphere.json` files; create `src/render/__tests__/atmosphere.test.ts`.

**Interfaces — produces:**
- `buildAtmosphere(body: BodyMeta, sceneColor, depth): { node, update(renderer, camera), dispose }`
- `AtmosphereRenderConfig.mie: { scattering: RGB; absorption: RGB; scaleHeight: number; anisotropy: RGB }`
- `AtmosphereRenderConfig.absorption?: { coefficients: RGB; centerHeight: number; halfWidth: number }` (metres and per-metre)

- [x] Write `atmosphere.test.ts` over the three JSON files: every coefficient finite and ≥ 0, heights > 0, each anisotropy in [0, 1). For Earth, integrate extinction along the overhead and horizontal sun paths: overhead transmits > 0.6 in every channel; horizontal red is > 5× blue. Run it: fails, `mie.scattering` is missing.
- [x] Update the type, files and shader (`mie` becomes `vec3`). Earth: mie scattering 3.996e-6, absorption 0.44e-6, g 0.8; ozone 0.65e-6, 1.881e-6, 0.085e-6 at 25 km ± 15 km. Mars and Venus keep today's look until Task 4.
- [x] Remove `ATMO_LUT`. `RenderPipeline` builds the atmosphere only when `gl.backend.isWebGPUBackend`.
- [x] `npm run check`; browser: `/mission/two-stage-ascent` without a flag matches the spike. Commit.

### Task 2: Delete the old sky

**Files:** delete `AtmosphereLimb.tsx`, `AtmosphereShell.tsx`, `atmosphereScatter.ts`; modify `VehicleSky.tsx`, `VehicleScene.tsx`, `BodyMaterial.tsx`, `PlanetTerrainTiles.tsx`, `trajectories.ts`, the planet files.

- [x] `VehicleSky` keeps only the stars and their brightness limit. `PlanetTerrainTiles` uses `'none'` in the vehicle view and keeps `'haze'` on the orbital map; the vehicle's parent body uses `'none'`, other bodies `'limb'`.
- [x] Replace `sky` with `hazeColor: string` (the old `sky.horizon`, read only by the orbital map's tint). Remove `sunIntensity`, `viewSamples`, `lightSamples`.
- [x] `npm run check`; browser: Earth from the Moon keeps its edge, the orbital map is unchanged. Commit.

### Task 3: Tile skirts

**Files:** modify `src/render/terrain/generatedTileSource.ts`; test `src/render/__tests__/terrainTiles.test.ts`.

**Interfaces — produces:** `withSkirt(tile: TerrainTileData, drop: number): TerrainTileData`, applied in `getTile` with `drop = tileEdgeMeters(radius, lod) / 100`. The far-away sphere (`bodySurfaceGeometry`) does not use it.

- [x] Write tests: a tile from the source has 192 triangles; every skirt triangle faces away from the tile centre; its lowest vertices sit below the straight edge of a tile two levels coarser. Run: fails.
- [x] Implement, pass, `npm run check`.
- [x] Browser: no specks at 1 km; time before and after. Commit.

### Task 4: Mars and Venus

**Files:** the two planet files.

- [x] Add `setBody` to the browser helper so the craft can be placed at either planet. Tune `mie` and Rayleigh density (same ratios) against surface, mid-altitude and low-sun views: Mars butterscotch by day, Venus dim ochre. Daytime wins over Mars's blue sunset.
- [x] `npm run check`. Commit.

### Task 5: Full checks

- [x] Fly the ascent from pad through staging; watch for steps, flicker and hazed debug lines (move those to the flame layer if hazed).
- [x] Six Earth views, the Moon, the orbital map, first-load stall, frame cost against the limits above.
- [x] Tests, typecheck, lint and build. Record known gaps in `docs/todo.md`. Commit.
