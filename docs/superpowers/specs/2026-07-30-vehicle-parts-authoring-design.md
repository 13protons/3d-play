# Vehicle Part Authoring — dev-write bake loop + sandbox tooling

Status: **Approved**, 2026-07-30. Follows
[2026-07-06-vehicle-part-meshes-design.md](2026-07-06-vehicle-part-meshes-design.md).

## Problem

The part-mesh pipeline from the previous spec is complete in code and has **zero
assets**. `public/models/parts/` is empty and nothing is tracked in git, but all three
parts in `two-stage-ascent.json` set `meshId`. The spec's step 2 — "the author moves
`<id>.glb` into `public/models/parts/`" — never happened, while step 3 (setting
`meshId`) did.

A missing asset does not degrade; it takes down the flight view:

1. Vite's SPA fallback serves `index.html` at **HTTP 200** for
   `/models/parts/booster.glb` — not a 404.
2. `useGLTF` parses HTML as JSON and throws
   `Could not load /models/parts/booster.glb: Unexpected token '<'`.
3. `Suspense fallback={null}` (`Vessel.tsx:171`) catches *loading*, not *errors*.
4. Nothing catches the error, `<CanvasImpl>` unmounts, and the vehicle view goes black
   — HUD included.

Verified in the browser on 2026-07-30. Stripping `meshId` at the network layer restores
the full vehicle view (three-part stack, staging, navball, terrain), which confirms
every other part of the pipeline works.

The root cause of the gap is workflow, not architecture: baking requires an author to
click Export in a sandbox, find the file in the downloads folder, and move it into the
repo by hand. That step is easy to skip and impossible to script.

## Goals

- A missing or corrupt part mesh degrades to the `PartShape` primitive. Never a black
  screen.
- Baking a part is one click, writing straight into the repo.
- The craft in flight renders the detailed builder geometry (ribbed tanks, lathe-turned
  bell nozzle, heat-shielded capsule) instead of primitives.
- Sculpting a part does not require editing source constants or reloading to switch
  parts.

## Non-goals

- A defined art style. The near-term bar is "more sophisticated than cylinders and
  cones," judged from screenshots once the existing builders are visible in flight.
- Runtime geometry generation. Baking stays: it is where expensive one-time work
  (merging, tangents, AO baked to vertex colors, decimation) belongs as detail grows.
- Part-level authoring in the scene editor, VAB-style assembly, or a part catalog. See
  [../../scenario-editor-followups-2026-07-30.md](../../scenario-editor-followups-2026-07-30.md).
- Production file writes. The write endpoint is dev-only by construction.

## Architecture

Four units, each usable and testable on its own.

### 1. Builders — `src/parts/builders/`

Moved from `src/spike/parts/`. Pure `params → Group` functions, unchanged in behavior.
The rename reflects that these are the canonical source of shipped art rather than
throwaway spike code. The game imports nothing from this directory — it only ever loads
`.glb`. Only the sandbox route imports it, so the move touches one import site plus the
existing builder tests.

`PART_BUILDERS` becomes:

```ts
export interface PartSpec<P extends object> {
  defaults: P
  build(params: P): Group
}
export type PartId = 'booster' | 'upper' | 'capsule'
// Each entry keeps its own params type; the map is read through a helper that
// preserves the correlation between defaults and build rather than widening to
// a shared params type.
export const PART_SPECS: { [K in PartId]: PartSpec<PartParams[K]> }
```

Params live in one introspectable place so the GUI can bind to them and so saved params
can be replayed. `build` stays pure.

### 2. Dev-write plugin — `vite-plugin-dev-write.ts`

Registered via `configureServer`, so it is absent from `vite build` output.

**Write endpoint.** `POST /__dev/write?path=<repo-relative-path>` with the file bytes as
the raw request body. Responds `200 {"path": "...", "bytes": 12345}` on success, or
`400` with a message on a rejected path.

**Path safety.** Extracted as a pure function
`resolveWritePath(requestedPath): { ok: true, absolute: string } | { ok: false, reason: string }`
so it is unit-testable without a server. Rules, all of which must pass:

- matches one of the allowlisted prefixes: `models/parts/`, `data/scenarios/`
- contains no `..` segment
- is not absolute
- after resolution against `public/`, still lies inside `public/`

`data/scenarios/` is allowlisted now so the scene editor's commit path (Medium Priority
1 in the follow-ups doc) picks it up later with no plugin change.

**404 middleware.** Serves `/models/parts/*` and returns a genuine `404` when the file
is absent, instead of letting the SPA fallback answer `200` with `index.html`. This
converts the confusing JSON-parse error into an honest "not found" and is what makes the
error boundary's job legible.

### 3. Sandbox — `src/parts/Sandbox.tsx`

Replaces `src/spike/PartsSandbox.tsx`. Route stays `/_spike/parts`.

- **Part switcher.** Options derived from `PART_SPECS` keys. Selection lives in the URL
  as `?part=<id>`, so a reload keeps your place and a part is linkable. Defaults to
  `booster` when the param is absent or unknown.
- **Live params.** A `lil-gui` panel bound to a working copy of the active spec's
  `defaults` (already a dependency). Geometry rebuilds on change; the previous geometry
  is disposed.
- **Assembly preview.** A toggle that stacks all three parts using
  `resolvePartTransforms` (`src/sim/vehicle/aggregation.ts:150`) fed the `parts` array
  from `two-stage-ascent.json`. That is the same pure, already-tested function `Vessel`
  uses, so proportions and seams are truthful by construction rather than
  reimplemented. Save is disabled in this mode — baking is per part.
- **Save to repo.** POSTs the exported GLB to the write endpoint and reports the written
  path and byte count, or the error. Replaces the download-based Export.
- **Params sidecar.** Saving also writes `<id>.params.json` beside the GLB with the
  params used. On open, the sandbox loads that file when present and seeds the GUI from
  it, falling back to `defaults`. Without this, dragging sliders and baking leaves no
  way back to the values that produced the shipped asset.

`exportGroupToGlb` keeps its `GLTFExporter.parseAsync` core; only the delivery changes
from `a.click()` to a POST.

### 4. Runtime fallback — `src/render/Vessel.tsx`

`BakedPart` gains an error boundary whose fallback renders `<PartShape render={...} />`.
Consequences:

- A missing, corrupt, or 404'd mesh shows the primitive. The flight view survives.
- The boundary is keyed on `meshId` alone. `useGLTF` caches failures, so keying on
  anything that changes per render would retry-loop.
- One log line per mounted boundary, not per frame. Two parts sharing a `meshId` each
  log — that is information, not spam.

`BakedPart` needs `render` in addition to `meshId` so the fallback can draw the right
primitive.

## Data flow

Describes the end state after both phases. In Phase 1 steps 1–2 collapse to "open the
sandbox with `const PART` set to the part you want."

1. Author opens `/_spike/parts?part=booster`; the sandbox seeds the GUI from
   `booster.params.json` if it exists, else from `PART_SPECS.booster.defaults`.
2. Author drags sliders; geometry rebuilds live via HMR-free local state.
3. Author clicks **Save to repo**. The GLB lands at
   `public/models/parts/booster.glb` and the params at
   `public/models/parts/booster.params.json`.
4. Author reloads `/mission/two-stage-ascent` and presses `m`. `Vessel` sees `meshId`,
   `useGLTF` loads the committed GLB, and the part renders as baked hardware.
5. If the GLB is absent, the 404 middleware answers honestly, the error boundary
   catches, and the primitive renders instead.

## Testing

**Unit (Vitest, no browser):**

- `resolveWritePath` — rejects `..` segments, absolute paths, and non-allowlisted
  prefixes; accepts both allowlisted prefixes; rejects a path that escapes `public/`
  after resolution.
- Error boundary — mock `useGLTF` to throw, render `BakedPart`, assert `PartShape`
  renders and the flight subtree survives. jsdom; no WebGPU needed.
- Builders — existing bounding-box, origin, axis, and determinism tests carry over
  unchanged to the new path. Add: every `PART_SPECS` entry's `defaults` produces finite,
  non-empty geometry.
- Params sidecar — params survive a JSON round-trip and seed the GUI shape.

**Manual (browser, driven via Chrome DevTools MCP):**

- Bake all three parts; confirm the files appear in `public/models/parts/`.
- Fly `two-stage-ascent`: baked meshes render, staging works, the plume fires at the
  active stage's nozzle. Capture a screenshot.
- Delete one GLB and reload: that part falls back to its primitive, the rest of the
  craft and the HUD are unaffected.
- Assembly preview proportions match the flown craft.

## Sequencing

**Phase 1 — make it work and look at it.** Dev-write plugin (endpoint + 404
middleware + path-safety tests), error boundary, and a **Save to repo** button wired
into the *existing* sandbox — the endpoint is not proven until something writes through
it. Phase 1 keeps the current hardcoded `const PART`, so baking all three means editing
that constant twice and clicking Save three times. That is acceptable once; removing it
is Phase 2's job. Then fly the craft and evaluate from screenshots. This is the smallest
path out of primitives and it establishes what detailing is actually needed.

**Phase 2 — the sculpting tools.** Builder move to `src/parts/builders/`, `PART_SPECS`,
part switcher, lil-gui params, params sidecar, assembly preview.

Phase 1 deliberately precedes any decision about added geometric detail.

## Assumptions to verify during implementation

- `GLTFExporter` output written by the endpoint loads back through `useGLTF` with its
  authored PBR materials, metre scale, origin, and +Z long axis intact. Round-trip one
  part before baking all three.
- A cloned `useGLTF` subtree renders correctly on the vehicle layer through the existing
  multi-pass pipeline (`renderLayers.ts` / `VehicleSceneRenderPasses`).
- Raw-body POST reaches the Vite middleware intact as bytes (no encoding mangling of
  binary payloads).
- React error boundaries catch `useGLTF`'s thrown load failure. If drei surfaces the
  failure through a route that a boundary cannot see, fall back to a `HEAD` preflight on
  `partMeshUrl(meshId)` and gate `BakedPartMesh` on the result.

## Success criteria

- Deleting any file in `public/models/parts/` never black-screens the flight view; the
  affected part renders as its primitive and everything else is unaffected.
- Baking a part is one click and writes into the repo, with no downloads-folder step.
- `two-stage-ascent` renders booster, upper, and capsule as baked meshes with the
  builders' detail, in a screenshot, under current lighting.
- The sandbox switches parts and previews the full stack without a source edit.
- `npm run check` (typecheck + lint + test) is clean.
