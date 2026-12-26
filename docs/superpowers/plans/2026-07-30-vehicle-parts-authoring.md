# Vehicle Part Authoring Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make baking a part one click that writes into the repo, make a missing part mesh degrade to its primitive instead of black-screening the flight view, and get the existing detailed builder geometry visible in flight.

**Architecture:** Keep the baked-GLB pipeline. Add a dev-only Vite middleware that accepts a POSTed GLB and writes it under `public/`, guarded by a pure allowlist path resolver, plus a second middleware that returns real 404s for `/models/parts/*` so Vite's SPA fallback stops masking missing assets as HTTP 200 HTML. Wrap `BakedPart` in a React error boundary that falls back to `PartShape`. Then upgrade the sandbox into a real sculpting tool: part switcher, live params, params sidecar, and a full-stack assembly preview that reuses the game's own `resolvePartTransforms`.

**Tech Stack:** TypeScript, React 19, React Three Fiber v9, three r183 (WebGPU), Vite 8, Vitest 4, lil-gui (already a dependency), zustand.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-30-vehicle-parts-authoring-design.md`. Read it before starting.
- The write endpoint MUST be dev-only — registered via `configureServer` with `apply: 'serve'`, never present in a `vite build` output.
- Allowlisted write prefixes, exactly: `models/parts/`, `data/scenarios/`.
- Tests in this repo are **pure-logic Vitest only**. There is no jsdom environment and no component-testing library, and this plan does not add one. Component behavior is verified in the browser via Chrome DevTools MCP. Do not add `jsdom`, `@testing-library/*`, or a `test` block to `vite.config.ts`.
- `npm run check` (= `typecheck && lint && test`) must be clean at the end of every task.
- Two tsconfigs: `tsconfig.app.json` includes `src` with DOM libs and NO node types; `tsconfig.node.json` includes only `vite.config.ts` with node types and NO DOM. Code under `src/` must not import `node:*`.
- Part frame convention: length runs along local **+Z**, geometry centered at the origin, nozzle exit at the **−Z** end. Units are metres.
- Commit after every task. Conventional-commit style, matching the existing log (`feat(parts):`, `fix(render):`, `chore(parts):`).
- Branch is `feat/vehicle-parts`. Do not create a worktree; work directly on this branch.

---

## File Structure

**Phase 1**

- Create `src/dev/devWritePath.ts` — pure path validator. No node imports (it compiles under `tsconfig.app.json`).
- Create `src/dev/__tests__/devWritePath.test.ts` — validator tests.
- Create `vite/devWritePlugin.ts` — the dev-only plugin (node fs/path live here).
- Modify `tsconfig.node.json` — add `vite/**/*.ts` to `include`.
- Modify `vite.config.ts` — register the plugin.
- Create `src/render/PartMeshBoundary.tsx` — error boundary degrading to a fallback node.
- Create `src/render/__tests__/partMeshBoundary.test.ts` — static contract test.
- Modify `src/render/Vessel.tsx:132`, `:169-175` — pass `render` into `BakedPart`, wrap in the boundary.
- Modify `src/spike/parts/exportGlb.ts` — add `saveGroupToRepo`.
- Modify `src/spike/PartsSandbox.tsx` — add a "Save to repo" button.
- Create `public/models/parts/{booster,upper,capsule}.glb` — baked output, committed.

**Phase 2**

- Move `src/spike/parts/*` → `src/parts/builders/*` (with `__tests__`), `src/spike/PartsSandbox.tsx` → `src/parts/Sandbox.tsx`.
- Modify `src/parts/builders/assemblies.ts` — replace `PART_BUILDERS` with `PART_SPECS`.
- Modify `src/App.tsx` — update the sandbox route import.
- Modify `src/sim/vehicle/mat3.ts` — add `quaternionFromMat3` (moved out of `Vessel.tsx`).
- Modify `src/render/Vessel.tsx` — import the moved helper instead of defining it.
- Create `src/parts/AssemblyPreview.tsx` — stacked three-part preview.
- Create `public/models/parts/{booster,upper,capsule}.params.json` — params sidecars.

---

# PHASE 1 — make it work and look at it

## Task 1: Dev-write path validator

**Files:**
- Create: `src/dev/devWritePath.ts`
- Test: `src/dev/__tests__/devWritePath.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `DEV_WRITE_ALLOWED_PREFIXES: readonly string[]`, `type DevWritePathResult = { ok: true; relative: string } | { ok: false; reason: string }`, `resolveWritePath(requested: string | null | undefined): DevWritePathResult`. Task 2 imports all three.

- [ ] **Step 1: Write the failing test**

Create `src/dev/__tests__/devWritePath.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { resolveWritePath } from '../devWritePath'

describe('resolveWritePath', () => {
  it('accepts an allowlisted part mesh path', () => {
    expect(resolveWritePath('models/parts/booster.glb')).toEqual({
      ok: true,
      relative: 'models/parts/booster.glb',
    })
  })

  it('accepts an allowlisted scenario path', () => {
    expect(resolveWritePath('data/scenarios/my-scene.json')).toEqual({
      ok: true,
      relative: 'data/scenarios/my-scene.json',
    })
  })

  it('rejects a missing path', () => {
    expect(resolveWritePath(null).ok).toBe(false)
    expect(resolveWritePath('').ok).toBe(false)
  })

  it('rejects an absolute posix path', () => {
    expect(resolveWritePath('/etc/passwd').ok).toBe(false)
  })

  it('rejects an absolute windows path', () => {
    expect(resolveWritePath('C:/Windows/system32/x.dll').ok).toBe(false)
  })

  it('rejects traversal out of the allowlisted prefix', () => {
    expect(resolveWritePath('models/parts/../../../etc/passwd').ok).toBe(false)
  })

  it('rejects backslash traversal', () => {
    expect(resolveWritePath('models\\parts\\..\\..\\etc\\passwd').ok).toBe(false)
  })

  it('rejects a path outside the allowlist', () => {
    expect(resolveWritePath('src/main.tsx').ok).toBe(false)
    expect(resolveWritePath('index.html').ok).toBe(false)
  })

  it('rejects a directory rather than a file', () => {
    expect(resolveWritePath('models/parts/').ok).toBe(false)
  })

  it('explains why it rejected', () => {
    const result = resolveWritePath('src/main.tsx')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('models/parts/')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/dev/__tests__/devWritePath.test.ts`
Expected: FAIL — cannot resolve `../devWritePath`.

- [ ] **Step 3: Write minimal implementation**

Create `src/dev/devWritePath.ts`:

```ts
/**
 * Validates a repo-relative asset path for the dev-only write endpoint.
 *
 * Pure string logic with no node imports, so it compiles under the app
 * tsconfig (which has no node types) and is unit-testable without a server.
 * The plugin performs a second containment check after joining to public/ —
 * these rules should make that unreachable, but writing to disk earns a belt
 * and braces.
 */

export const DEV_WRITE_ALLOWED_PREFIXES = ['models/parts/', 'data/scenarios/'] as const

export type DevWritePathResult =
  | { ok: true; relative: string }
  | { ok: false; reason: string }

export function resolveWritePath(requested: string | null | undefined): DevWritePathResult {
  if (!requested) return { ok: false, reason: 'path is required' }

  // Normalize separators first so backslash traversal can't slip past the
  // segment check below.
  const normalized = requested.replace(/\\/g, '/')

  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    return { ok: false, reason: 'path must be relative' }
  }
  if (normalized.split('/').includes('..')) {
    return { ok: false, reason: 'path must not contain ".." segments' }
  }
  if (normalized.endsWith('/')) {
    return { ok: false, reason: 'path must name a file, not a directory' }
  }
  if (!DEV_WRITE_ALLOWED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return {
      ok: false,
      reason: `path must start with one of: ${DEV_WRITE_ALLOWED_PREFIXES.join(', ')}`,
    }
  }
  return { ok: true, relative: normalized }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/dev/__tests__/devWritePath.test.ts`
Expected: PASS, 10 tests.

- [ ] **Step 5: Commit**

```bash
git add src/dev/devWritePath.ts src/dev/__tests__/devWritePath.test.ts
git commit -m "feat(dev): allowlisted path validator for the dev write endpoint"
```

---

## Task 2: Dev-write Vite plugin

**Files:**
- Create: `vite/devWritePlugin.ts`
- Modify: `tsconfig.node.json` (add `vite/**/*.ts` to `include`)
- Modify: `vite.config.ts`

**Interfaces:**
- Consumes: `resolveWritePath` from `src/dev/devWritePath.ts` (Task 1).
- Produces: `devWritePlugin(publicDir?: string): Plugin`. Endpoint contract used by Task 4: `POST /__dev/write?path=<relative>` with raw bytes as the body, responding `200 {"path": string, "bytes": number}` or a non-2xx with a plain-text reason.

- [ ] **Step 1: Create the plugin**

Create `vite/devWritePlugin.ts`:

```ts
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { Plugin } from 'vite'
import { resolveWritePath } from '../src/dev/devWritePath'

/**
 * Dev-only asset writing plus honest 404s for baked part meshes.
 *
 * Two middlewares, both registered in the configureServer body so they run
 * BEFORE Vite's internal middlewares (returning a function instead would place
 * them after, which is too late to beat the SPA fallback):
 *
 * 1. GET /models/parts/* → a real 404 when the file is absent. Without this,
 *    Vite's SPA fallback answers 200 with index.html, useGLTF tries to parse
 *    HTML as JSON, and a missing mesh reads as "Unexpected token '<'".
 * 2. POST /__dev/write?path=... → writes the raw request body under public/,
 *    gated by the allowlist validator.
 *
 * `apply: 'serve'` keeps all of this out of production builds.
 */
export function devWritePlugin(publicDir = 'public'): Plugin {
  const root = resolve(publicDir)

  return {
    name: 'dev-write',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0]
        if (!path.startsWith('/models/parts/')) return next()
        if (existsSync(join(root, path.slice(1)))) return next()
        res.statusCode = 404
        res.setHeader('content-type', 'text/plain')
        res.end(`not found: ${path}`)
      })

      server.middlewares.use('/__dev/write', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end('POST only')
          return
        }

        // Connect strips the mount path, so req.url is "/?path=..." here.
        const requested = new URL(req.url ?? '', 'http://localhost').searchParams.get('path')
        const check = resolveWritePath(requested)
        if (!check.ok) {
          res.statusCode = 400
          res.end(check.reason)
          return
        }

        const absolute = join(root, check.relative)
        const containment = relative(root, absolute)
        if (containment.startsWith('..') || containment.startsWith(sep)) {
          res.statusCode = 400
          res.end('path escapes public/')
          return
        }

        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('error', () => {
          res.statusCode = 400
          res.end('request stream error')
        })
        req.on('end', () => {
          void (async () => {
            try {
              const body = Buffer.concat(chunks)
              await mkdir(dirname(absolute), { recursive: true })
              await writeFile(absolute, body)
              res.statusCode = 200
              res.setHeader('content-type', 'application/json')
              res.end(JSON.stringify({ path: check.relative, bytes: body.byteLength }))
            } catch (error) {
              res.statusCode = 500
              res.end(error instanceof Error ? error.message : String(error))
            }
          })()
        })
      })
    },
  }
}
```

- [ ] **Step 2: Add the plugin directory to the node tsconfig**

Modify `tsconfig.node.json` — change the last line from `"include": ["vite.config.ts"]` to:

```json
  "include": ["vite.config.ts", "vite/**/*.ts"]
```

- [ ] **Step 3: Register the plugin**

Modify `vite.config.ts`:

```ts
import { defineConfig } from 'vite'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import { devWritePlugin } from './vite/devWritePlugin'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    devWritePlugin(),
  ],
})
```

- [ ] **Step 4: Verify typecheck and lint are clean**

Run: `npm run typecheck && npm run lint`
Expected: no errors. If `tsc` complains that `src/dev/devWritePath.ts` is included by two projects, that is expected and harmless under `tsc -b`; if it errors, import the validator with an explicit `.ts` extension (`allowImportingTsExtensions` is on in both tsconfigs).

- [ ] **Step 5: Verify the endpoint end to end**

Start the dev server (`npm run dev`, background) and run:

```bash
# rejected: not allowlisted
curl -s -o /dev/null -w '%{http_code}\n' -X POST --data-binary 'x' \
  'http://localhost:5173/__dev/write?path=src/pwned.ts'          # expect 400
# rejected: traversal
curl -s -o /dev/null -w '%{http_code}\n' -X POST --data-binary 'x' \
  'http://localhost:5173/__dev/write?path=models/parts/../../pwned' # expect 400
# accepted
curl -s -X POST --data-binary 'hello' \
  'http://localhost:5173/__dev/write?path=models/parts/_probe.bin'  # expect {"path":...,"bytes":5}
# honest 404 for a missing mesh
curl -s -o /dev/null -w '%{http_code}\n' \
  'http://localhost:5173/models/parts/nope.glb'                     # expect 404
```

Then delete the probe: `rm public/models/parts/_probe.bin`

- [ ] **Step 6: Commit**

```bash
git add vite/devWritePlugin.ts vite.config.ts tsconfig.node.json
git commit -m "feat(dev): dev-only write endpoint and real 404s for part meshes"
```

---

## Task 3: Error boundary — a failed mesh degrades to its primitive

**Files:**
- Create: `src/render/PartMeshBoundary.tsx`
- Test: `src/render/__tests__/partMeshBoundary.test.ts`
- Modify: `src/render/Vessel.tsx` (lines ~132 and ~168-182)

**Interfaces:**
- Consumes: `PartRender` from `src/sim/vehicle/parts.ts`.
- Produces: `PartMeshBoundary` component with props `{ meshId: string; fallback: ReactNode; children: ReactNode }`.

Note on testing: this repo has no jsdom environment or component-testing library, and per the Global Constraints this plan does not add one. The unit test covers the static error-to-state contract; the actual visual degradation is verified in the browser in Task 4, Step 5.

- [ ] **Step 1: Write the failing test**

Create `src/render/__tests__/partMeshBoundary.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/render/__tests__/partMeshBoundary.test.ts`
Expected: FAIL — cannot resolve `../PartMeshBoundary`.

- [ ] **Step 3: Write minimal implementation**

Create `src/render/PartMeshBoundary.tsx`:

```tsx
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
    // Once per mounted meshId, not per frame — the boundary only catches once.
    console.warn(
      `[parts] baked mesh "${this.props.meshId}" failed to load; falling back to its primitive`,
      error,
    )
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/render/__tests__/partMeshBoundary.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Wire it into Vessel**

In `src/render/Vessel.tsx`, add the import next to the other local render imports:

```ts
import { PartMeshBoundary } from './PartMeshBoundary'
```

Replace the part-body line (currently line 132):

```tsx
            {usesBakedMesh(p) ? <BakedPart meshId={p.meshId!} /> : <PartShape render={p.render} />}
```

with:

```tsx
            {usesBakedMesh(p) ? (
              <BakedPart meshId={p.meshId!} render={p.render} />
            ) : (
              <PartShape render={p.render} />
            )}
```

Replace the `BakedPart` component (currently lines 168-175):

```tsx
/** A baked .glb part loaded by meshId. Materials travel with the asset. */
function BakedPart({ meshId }: { meshId: string }) {
  return (
    <Suspense fallback={null}>
      <BakedPartMesh meshId={meshId} />
    </Suspense>
  )
}
```

with:

```tsx
/**
 * A baked .glb part loaded by meshId. Materials travel with the asset.
 * Suspense covers loading; the boundary covers failure, degrading to the same
 * primitive an un-baked part would render. Keyed on meshId so a cached load
 * failure can't retry-loop.
 */
function BakedPart({ meshId, render }: { meshId: string; render: PartRender }) {
  return (
    <PartMeshBoundary key={meshId} meshId={meshId} fallback={<PartShape render={render} />}>
      <Suspense fallback={null}>
        <BakedPartMesh meshId={meshId} />
      </Suspense>
    </PartMeshBoundary>
  )
}
```

- [ ] **Step 6: Verify the whole suite and typecheck**

Run: `npm run check`
Expected: PASS, clean.

- [ ] **Step 7: Verify in the browser that the black screen is gone**

`public/models/parts/` is still empty at this point, so this is the exact scenario that black-screened before. Start the dev server, then drive Chrome DevTools MCP:

1. Navigate to `http://localhost:5173/mission/two-stage-ascent`
2. Press `m` to switch to the vehicle view
3. Screenshot to `logs/task3-fallback.png`

Expected: the three-part primitive stack renders, the HUD/navball/staging panels are present, and the console shows three `[parts] baked mesh ... failed to load` warnings plus 404s (not `Unexpected token '<'`). Expected NOT to see: a black screen.

- [ ] **Step 8: Commit**

```bash
git add src/render/PartMeshBoundary.tsx src/render/__tests__/partMeshBoundary.test.ts src/render/Vessel.tsx
git commit -m "fix(render): a failed baked mesh degrades to its primitive, not a black screen"
```

---

## Task 4: Save to repo, and bake the three existing parts

**Files:**
- Modify: `src/spike/parts/exportGlb.ts`
- Modify: `src/spike/PartsSandbox.tsx`
- Create: `public/models/parts/booster.glb`, `upper.glb`, `capsule.glb`

**Interfaces:**
- Consumes: the `POST /__dev/write` contract from Task 2.
- Produces: `saveGroupToRepo(object: Object3D, id: string): Promise<{ path: string; bytes: number }>`. Task 7 calls it again for the params sidecar.

- [ ] **Step 1: Add the save helper**

Append to `src/spike/parts/exportGlb.ts`:

```ts
/**
 * Export a THREE object to .glb and write it straight into the repo through the
 * dev-only write endpoint. Beats the download-and-move-it-yourself loop that
 * left public/models/parts/ empty while the scenario already referenced meshIds.
 */
export async function saveGroupToRepo(
  object: Object3D,
  id: string,
): Promise<{ path: string; bytes: number }> {
  const exporter = new GLTFExporter()
  const glb = (await exporter.parseAsync(object, { binary: true })) as ArrayBuffer
  const response = await fetch(`/__dev/write?path=models/parts/${id}.glb`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: glb,
  })
  if (!response.ok) {
    throw new Error(`save failed (${response.status}): ${await response.text()}`)
  }
  return (await response.json()) as { path: string; bytes: number }
}
```

- [ ] **Step 2: Add the Save to repo button**

In `src/spike/PartsSandbox.tsx`, extend the import:

```ts
import { exportGroupToGlb, saveGroupToRepo } from './parts/exportGlb'
```

Add a handler beside `onExport`:

```ts
  async function onSave() {
    setStatus('saving…')
    try {
      const { path, bytes } = await saveGroupToRepo(object, PART)
      setStatus(`wrote ${path} (${bytes.toLocaleString()} bytes)`)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    }
  }
```

Add the button directly after the existing Export button:

```tsx
        <button
          onClick={() => void onSave()}
          style={{ marginTop: 8, marginLeft: 8, padding: '8px 14px', cursor: 'pointer' }}
        >
          Save to repo
        </button>
```

- [ ] **Step 3: Bake all three parts**

`PART` is still a hardcoded const at `src/spike/PartsSandbox.tsx:9`. For each of `booster`, `upper`, `capsule`:

1. Set `const PART: keyof typeof PART_BUILDERS = '<id>'`
2. With the dev server running, load `http://localhost:5173/_spike/parts`
3. Click **Save to repo**
4. Confirm the status line reports a byte count

Then verify all three landed:

```bash
ls -la public/models/parts/
```

Expected: `booster.glb`, `upper.glb`, `capsule.glb`, each non-zero.

Leave `PART` set to `'booster'` when done.

- [ ] **Step 4: Verify the GLB round-trip in flight**

Drive Chrome DevTools MCP:

1. Navigate to `http://localhost:5173/mission/two-stage-ascent`
2. Press `m` for the vehicle view
3. Screenshot to `logs/task4-baked.png`
4. Check the console

Expected: the craft renders the baked geometry — ribbed tank bodies, a visible bell nozzle at the booster's aft end, the gumdrop capsule with its heat-shield disc. No `[parts] ... failed to load` warnings, no 404s for `.glb`. Confirm scale and orientation look right (parts stacked along the craft's long axis, nozzle pointing aft, nothing inside-out or giant).

If the parts render at the wrong scale or axis, that is the spec's first "assumption to verify" failing — stop and report rather than patching around it.

- [ ] **Step 5: Verify graceful degradation**

```bash
mv public/models/parts/upper.glb /tmp/upper.glb.bak
```

Reload the mission in the vehicle view and screenshot to `logs/task4-degraded.png`.

Expected: the upper stage renders as a plain primitive cylinder while booster and capsule stay baked; the HUD survives; console shows one `[parts] baked mesh "upper" failed to load` warning.

Restore it: `mv /tmp/upper.glb.bak public/models/parts/upper.glb`

- [ ] **Step 6: Commit**

```bash
git add src/spike/parts/exportGlb.ts src/spike/PartsSandbox.tsx public/models/parts/
git commit -m "feat(parts): one-click bake into the repo; bake booster, upper, capsule"
```

- [ ] **Step 7: STOP — Phase 1 review gate**

Report to the user with `logs/task4-baked.png`. Phase 1's purpose is to make the existing builder detail visible so the user can judge whether more detailing is needed. Do not begin Phase 2 without their read on the screenshot.

---

# PHASE 2 — the sculpting tools

## Task 5: Promote builders out of spike, introduce PART_SPECS

**Files:**
- Move: `src/spike/parts/` → `src/parts/builders/` (including `__tests__/`)
- Move: `src/spike/PartsSandbox.tsx` → `src/parts/Sandbox.tsx`
- Modify: `src/parts/builders/assemblies.ts`
- Modify: `src/parts/builders/__tests__/assemblies.test.ts`
- Modify: `src/App.tsx` (sandbox route import)

**Interfaces:**
- Consumes: `buildStageBody`, `buildBellNozzle`, `buildCapsule` (unchanged behavior).
- Produces: `type PartId = 'booster' | 'upper' | 'capsule'`, `interface PartParams`, `interface PartSpec<P>`, `PART_SPECS`, `PART_IDS: readonly PartId[]`. Tasks 6, 7, 8 all import from `src/parts/builders/assemblies`.
- Produces: `writeToRepo(relativePath: string, body: BodyInit, contentType: string): Promise<{ path: string; bytes: number }>` in `src/parts/builders/exportGlb.ts`. Task 7's `saveParamsToRepo` calls it rather than repeating the fetch/status-check/parse block.

- [ ] **Step 1: Move the files with git mv**

```bash
mkdir -p src/parts
git mv src/spike/parts src/parts/builders
git mv src/spike/PartsSandbox.tsx src/parts/Sandbox.tsx
```

- [ ] **Step 2: Fix the route import**

In `src/App.tsx`, update the sandbox import path from `./spike/PartsSandbox` to `./parts/Sandbox`. Leave the route path `/_spike/parts` unchanged — it is referenced by `appRoutes.ts` (`spikePartsPath`) and the main menu.

- [ ] **Step 3: Write the failing test for PART_SPECS**

Replace the contents of `src/parts/builders/__tests__/assemblies.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { Box3 } from 'three'
import { PART_IDS, PART_SPECS } from '../assemblies'

describe('PART_SPECS', () => {
  it('provides the three two-stage-ascent parts', () => {
    expect([...PART_IDS].sort()).toEqual(['booster', 'capsule', 'upper'])
  })

  it('every spec builds finite, non-empty geometry from its defaults', () => {
    for (const id of PART_IDS) {
      const spec = PART_SPECS[id]
      const box = new Box3().setFromObject(spec.build(spec.defaults as never))
      expect(box.isEmpty(), `${id} produced empty geometry`).toBe(false)
      for (const v of [box.min, box.max]) {
        expect(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)).toBe(true)
      }
    }
  })

  it('booster body radius ≈ 2 and its nozzle extends past the aft face (z < -6)', () => {
    const spec = PART_SPECS.booster
    const box = new Box3().setFromObject(spec.build(spec.defaults))
    expect(box.max.x).toBeCloseTo(2, 0)
    expect(box.min.z).toBeLessThan(-6) // nozzle bell hangs below the -length/2 = -6 face
  })

  it('capsule spans ±2 on Z with radius ≈ 1.6', () => {
    const spec = PART_SPECS.capsule
    const box = new Box3().setFromObject(spec.build(spec.defaults))
    expect(box.max.z).toBeCloseTo(2, 1)
    expect(box.max.x).toBeCloseTo(1.6, 0)
  })

  it('defaults match the render block in two-stage-ascent.json', () => {
    expect(PART_SPECS.booster.defaults.radius).toBe(2)
    expect(PART_SPECS.booster.defaults.length).toBe(12)
    expect(PART_SPECS.upper.defaults.radius).toBe(1.6)
    expect(PART_SPECS.upper.defaults.length).toBe(8)
  })
})
```

- [ ] **Step 4: Run test to verify it fails**

Run: `npx vitest run src/parts/builders/__tests__/assemblies.test.ts`
Expected: FAIL — `PART_SPECS` / `PART_IDS` are not exported.

- [ ] **Step 5: Rewrite assemblies.ts**

Replace `src/parts/builders/assemblies.ts` entirely:

```ts
import { Group } from 'three'
import { buildStageBody } from './tankBuilder'
import { buildBellNozzle } from './nozzleBuilder'
import { buildCapsule } from './capsuleBuilder'

export type PartId = 'booster' | 'upper' | 'capsule'

export const PART_IDS: readonly PartId[] = ['booster', 'upper', 'capsule'] as const

export interface StageParams {
  radius: number
  length: number
  color: string
  ribs: number
}

export interface CapsuleSpecParams {
  radius: number
  length: number
  color: string
}

export interface PartParams {
  booster: StageParams
  upper: StageParams
  capsule: CapsuleSpecParams
}

/**
 * A part's authoring surface: introspectable default params plus a pure
 * builder. Keeping defaults beside build lets the sandbox GUI bind to them and
 * lets a saved params sidecar be replayed.
 */
export interface PartSpec<P extends object> {
  defaults: P
  build(params: P): Group
}

/** A stage: tank body + a bell nozzle mounted at the -Z (aft) end. */
function buildStage(params: StageParams): Group {
  const { radius, length, color, ribs } = params
  const group = new Group()
  group.add(buildStageBody({ radius, length, color, ribs }))
  const nozzle = buildBellNozzle({
    throatRadius: radius * 0.25,
    exitRadius: radius * 0.7,
    length: radius * 1.2,
  })
  nozzle.position.set(0, 0, -length / 2) // throat at the aft face; bell opens further -Z
  group.add(nozzle)
  return group
}

export const PART_SPECS: { [K in PartId]: PartSpec<PartParams[K]> } = {
  booster: {
    defaults: { radius: 2, length: 12, color: '#b8bcc4', ribs: 7 },
    build: buildStage,
  },
  upper: {
    defaults: { radius: 1.6, length: 8, color: '#d8dce4', ribs: 4 },
    build: buildStage,
  },
  capsule: {
    defaults: { radius: 1.6, length: 4, color: '#e8b060' },
    build: buildCapsule,
  },
}
```

- [ ] **Step 6: Update the sandbox to the new API**

In `src/parts/Sandbox.tsx`, change the import and the two `PART_BUILDERS` references:

```ts
import { PART_SPECS, type PartId } from './builders/assemblies'
```

```ts
const PART: PartId = 'booster'
```

```ts
  const object = useMemo(() => {
    const spec = PART_SPECS[PART]
    return spec.build(spec.defaults as never)
  }, [])
```

Bind `spec` to a local and cast, exactly as Tasks 6 and 8 do. Indexing twice —
`PART_SPECS[PART].build(PART_SPECS[PART].defaults)` — does not compile: `PART_SPECS` is a
mapped type over a union of parameter shapes, so the second lookup widens to
`StageParams | CapsuleSpecParams` and fails with TS2345 against `build`'s narrower
parameter. This is the same limitation Step 3's test loop works around, and it has nothing
to do with `useMemo`.

Also update the `exportGlb` import path — it is now `./builders/exportGlb`.

- [ ] **Step 7: Extract the repo-write layer**

Task 4's review flagged two things that both live at the same seam: `saveGroupToRepo`
interpolates `id` into the URL without escaping (inert while `PART` is a closed literal
union, live the moment Task 6 makes it URL-driven), and Task 7 is about to add a second
writer that would duplicate the same fetch/status-check/parse block. Extract it once,
here, before either lands.

In `src/parts/builders/exportGlb.ts`, add the low-level writer above `saveGroupToRepo`:

```ts
/**
 * POST bytes to the dev-only write endpoint. The single place that knows the
 * endpoint's URL shape and its error contract, so a second writer (params
 * sidecars) does not duplicate the status-check-and-parse dance.
 */
export async function writeToRepo(
  relativePath: string,
  body: BodyInit,
  contentType: string,
): Promise<{ path: string; bytes: number }> {
  const response = await fetch(`/__dev/write?path=${encodeURIComponent(relativePath)}`, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body,
  })
  if (!response.ok) {
    throw new Error(`write failed (${response.status}): ${await response.text()}`)
  }
  return (await response.json()) as { path: string; bytes: number }
}
```

Note: `encodeURIComponent` escapes the `/` in `models/parts/...` to `%2F`, which the
endpoint decodes back with `decodeURIComponent` before validating — that round-trip is
already covered by the Task 1 validator tests. The point is that an `id` containing
`#`, `?`, or a space can no longer truncate or reshape the query string.

Then reduce `saveGroupToRepo` to its two real jobs — export, and delegate:

```ts
export async function saveGroupToRepo(
  object: Object3D,
  id: string,
): Promise<{ path: string; bytes: number }> {
  const exporter = new GLTFExporter()
  const glb = (await exporter.parseAsync(object, { binary: true })) as ArrayBuffer
  return writeToRepo(`models/parts/${id}.glb`, glb, 'application/octet-stream')
}
```

Leave `exportGroupToGlb` alone. It shares only the two `GLTFExporter` lines with
`saveGroupToRepo` and diverges immediately into the download path; wrapping that would
buy an indirection hop and no reuse.

- [ ] **Step 8: Run the full suite**

Run: `npm run check`
Expected: PASS. If any moved builder test still imports from `../../spike/parts/...`, fix the relative path.

- [ ] **Step 9: Verify a save still works end to end**

The refactor in Step 7 is on the only path that writes assets, and no unit test covers
it (it needs a live dev server). With `npm run dev` running, load
`http://localhost:5173/_spike/parts`, click **Save to repo**, and confirm the status
line still reports `wrote models/parts/booster.glb (<n> bytes)`. Then confirm the file
on disk is unchanged from what Task 4 committed:

```bash
git status --short public/models/parts/
```

Expected: no modification — the same params produce the same bytes. A dirty
`booster.glb` here means the refactor changed the payload, which is a bug.

- [ ] **Step 10: Commit**

```bash
git add -A src/parts src/spike src/App.tsx
git commit -m "refactor(parts): promote builders out of spike; PART_SPECS with introspectable defaults"
```

---

## Task 6: Part switcher with URL state

**Files:**
- Modify: `src/parts/Sandbox.tsx`

**Interfaces:**
- Consumes: `PART_IDS`, `PART_SPECS`, `PartId` (Task 5).
- Produces: nothing other tasks consume.

- [ ] **Step 1: Add the switcher**

Rewrite the body of `src/parts/Sandbox.tsx`'s component so the active part comes from the URL rather than a const. Use `react-router-dom`'s `useSearchParams` (the app already routes with react-router):

```tsx
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Canvas } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { makeWebGPURenderer } from '../render/webgpuRenderer'
import { PART_IDS, PART_SPECS, type PartId } from './builders/assemblies'
import { exportGroupToGlb, saveGroupToRepo } from './builders/exportGlb'

function isPartId(value: string | null): value is PartId {
  return value !== null && (PART_IDS as readonly string[]).includes(value)
}

export function PartsSandboxPage() {
  const [search, setSearch] = useSearchParams()
  const raw = search.get('part')
  // Unknown or absent → booster, so a stale link can't render nothing.
  const part: PartId = isPartId(raw) ? raw : 'booster'
  const [status, setStatus] = useState('')

  const object = useMemo(() => {
    const spec = PART_SPECS[part]
    return spec.build(spec.defaults as never)
  }, [part])

  async function onExport() {
    setStatus('exporting…')
    await exportGroupToGlb(object, part)
    setStatus(`downloaded ${part}.glb`)
  }

  async function onSave() {
    setStatus('saving…')
    try {
      const { path, bytes } = await saveGroupToRepo(object, part)
      setStatus(`wrote ${path} (${bytes.toLocaleString()} bytes)`)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div style={{ position: 'absolute', inset: 0, background: '#15171c' }}>
      <Canvas camera={{ position: [6, 4, 8], near: 0.01, far: 100, fov: 45 }} gl={makeWebGPURenderer()}>
        <directionalLight position={[5, 8, 5]} intensity={3} />
        <ambientLight intensity={0.15} />
        <gridHelper args={[20, 20, '#444', '#222']} />
        <primitive object={object} />
        <OrbitControls />
      </Canvas>
      <div style={{ position: 'absolute', top: 12, left: 12, color: '#cfe', fontFamily: 'monospace' }}>
        <div style={{ display: 'flex', gap: 6 }}>
          {PART_IDS.map((id) => (
            <button
              key={id}
              onClick={() => setSearch({ part: id }, { replace: true })}
              style={{
                padding: '6px 12px',
                cursor: 'pointer',
                fontFamily: 'monospace',
                background: id === part ? '#cfe' : 'transparent',
                color: id === part ? '#15171c' : '#cfe',
                border: '1px solid #cfe',
              }}
            >
              {id}
            </button>
          ))}
        </div>
        <button onClick={() => void onExport()} style={{ marginTop: 8, padding: '8px 14px', cursor: 'pointer' }}>
          Export GLB
        </button>
        <button
          onClick={() => void onSave()}
          style={{ marginTop: 8, marginLeft: 8, padding: '8px 14px', cursor: 'pointer' }}
        >
          Save to repo
        </button>
        <div style={{ marginTop: 6, opacity: 0.7 }}>{status}</div>
      </div>
    </div>
  )
}
```

**Amended after implementation.** The snippet above is what was planned; `src/parts/Sandbox.tsx`
is authoritative and differs in three ways that Task 7 builds on:
- `<primitive key={object.uuid}>`. Without a key the swap never reaches the viewport: R3F
  only applies a new `object` when the primitive is its parent's last child, and
  `<OrbitControls />` follows it.
- A `useEffect` cleanup disposes the outgoing object's geometries and materials, since R3F
  never disposes a `<primitive>`'s object.
- `status` is `{ part, text }` and renders only for the active part, so a "wrote capsule.glb"
  doesn't linger after switching to the booster.

- [ ] **Step 2: Narrow the write helpers to a known part id**

This task is the one that turns `id` from a closed literal into a URL-derived value,
so the seam it opens should close in the same commit. `isPartId` above already keeps an
arbitrary `?part=` out of `part` — this makes the type system enforce that for every
future caller, rather than relying on each one remembering to validate first.

In `src/parts/builders/exportGlb.ts`, change both public helpers from `id: string` to
`id: PartId`, importing the type only:

```ts
import type { PartId } from './assemblies'
```

```ts
export async function saveGroupToRepo(
  object: Object3D,
  id: PartId,
): Promise<{ path: string; bytes: number }> {
```

Apply the same change to `exportGroupToGlb`'s `id` parameter. `writeToRepo` keeps its
`relativePath: string` — it is the generic layer and Task 7 calls it with a `.params.json`
path, not a part id. This is a type-only import, so it adds no runtime edge and no cycle
(`assemblies.ts` does not import `exportGlb.ts`).

- [ ] **Step 3: Verify typecheck and lint**

Run: `npm run typecheck && npm run lint`
Expected: clean.

- [ ] **Step 4: Verify in the browser**

Drive Chrome DevTools MCP. Read the actual port from the dev server's own output — do
not assume 5173, it may be taken:

1. Navigate to `/_spike/parts`
2. Screenshot — expect the booster with three part buttons, `booster` highlighted
3. Click the `capsule` button, screenshot — expect the gumdrop capsule and the URL now `?part=capsule`
4. Reload the page — expect the capsule to persist
5. Navigate to `?part=nonsense` — expect the booster, not a blank canvas
6. Click **Save to repo** with `capsule` active, and confirm the status line reports
   `wrote models/parts/capsule.glb`. Then run `git status --short public/models/parts/`
   and expect no modification: the same defaults must still produce the same bytes.

- [ ] **Step 5: Commit**

```bash
git add src/parts/Sandbox.tsx src/parts/builders/exportGlb.ts
git commit -m "feat(parts): sandbox part switcher with the selection in the URL"
```

---

## Task 7: Live params via lil-gui, with a params sidecar

**Files:**
- Modify: `src/parts/Sandbox.tsx`
- Modify: `src/parts/builders/exportGlb.ts`
- Create: `public/models/parts/*.params.json` (written by the app)

**Interfaces:**
- Consumes: `PART_SPECS` (Task 5), `writeToRepo` (Task 5), `saveGroupToRepo` (Task 4).
- Produces: `saveParamsToRepo(params: object, id: string): Promise<{ path: string; bytes: number }>`, `loadParamsFromRepo<P>(id: string, fallback: P): Promise<P>`.

- [ ] **Step 1: Add the sidecar helpers**

Append to `src/parts/builders/exportGlb.ts`:

```ts
/**
 * Write the params that produced a baked mesh beside it. Without this, dragging
 * sliders and baking leaves no way back to the values that made the shipped
 * asset — the code defaults would be all that survives.
 */
export async function saveParamsToRepo(
  params: object,
  id: string,
): Promise<{ path: string; bytes: number }> {
  return writeToRepo(
    `models/parts/${id}.params.json`,
    JSON.stringify(params, null, 2),
    'application/json',
  )
}

/**
 * Read a part's saved params, falling back to the spec defaults when no sidecar
 * has been written yet. Only keys present in `fallback` are taken, so a stale
 * sidecar can't inject unknown params into a builder.
 */
export async function loadParamsFromRepo<P extends object>(id: string, fallback: P): Promise<P> {
  try {
    const response = await fetch(`/models/parts/${id}.params.json`)
    if (!response.ok) return fallback
    const saved = (await response.json()) as Record<string, unknown>
    const merged = { ...fallback } as Record<string, unknown>
    for (const key of Object.keys(fallback)) {
      if (key in saved && typeof saved[key] === typeof merged[key]) merged[key] = saved[key]
    }
    return merged as P
  } catch {
    return fallback
  }
}
```

Note: `loadParamsFromRepo` relies on the Task 2 404 middleware answering honestly for a missing sidecar. Without it the SPA fallback would return `index.html` at 200 and `response.json()` would throw — which the `catch` also covers, so the fallback still holds.

- [ ] **Step 2: Bind lil-gui to the active part's params**

In `src/parts/Sandbox.tsx`, add imports:

```ts
import { useEffect, useMemo, useRef, useState } from 'react'
import GUI from 'lil-gui'
import { exportGroupToGlb, loadParamsFromRepo, saveParamsToRepo, saveGroupToRepo } from './builders/exportGlb'
```

Replace the `object` memo with params-driven state:

The GUI must survive a slider drag, so lil-gui owns a mutable params object in a
ref and publishes a version counter on change. Rebuilding the GUI from a
`params` state value would tear the panel down mid-drag; a ref plus a counter
keeps the effect's dependencies honest with no lint suppression.

```tsx
  // lil-gui mutates this object directly; `version` is how those mutations
  // reach React. Keeping params in a ref (not state) means a slider drag never
  // re-runs the GUI-building effect and tears the panel down under the cursor.
  const paramsRef = useRef<Record<string, unknown> | null>(null)
  const [seeded, setSeeded] = useState(false)
  const [version, setVersion] = useState(0)
  const guiHostRef = useRef<HTMLDivElement>(null)

  // Seed params from the sidecar (or defaults) whenever the active part changes.
  useEffect(() => {
    let cancelled = false
    setSeeded(false)
    paramsRef.current = null
    void loadParamsFromRepo(part, PART_SPECS[part].defaults as Record<string, unknown>).then((seed) => {
      if (cancelled) return
      paramsRef.current = { ...seed }
      setSeeded(true)
      setVersion((v) => v + 1)
    })
    return () => {
      cancelled = true
    }
  }, [part])

  // One GUI per part, torn down when the part changes or on unmount.
  useEffect(() => {
    const host = guiHostRef.current
    const params = paramsRef.current
    if (!seeded || !host || !params) return
    const gui = new GUI({ container: host, title: part })
    for (const key of Object.keys(params)) {
      const value = params[key]
      const controller =
        typeof value === 'string' && value.startsWith('#')
          ? gui.addColor(params, key)
          : gui.add(params, key)
      controller.onChange(() => setVersion((v) => v + 1))
    }
    return () => gui.destroy()
  }, [part, seeded])

  const object = useMemo(() => {
    const params = paramsRef.current
    if (!seeded || !params) return null
    // `version` is the dependency that matters — paramsRef is mutated in place.
    void version
    return PART_SPECS[part].build({ ...params } as never)
  }, [part, seeded, version])
```

Keep Task 6's disposal effect as it is, changing only `object.traverse` to
`object?.traverse` now that `object` can be null. It already frees geometry and materials
whenever `object` changes, which now includes every slider drag.

Guard the canvas content and the save handlers on `object` being non-null, and render the GUI host:

```tsx
        {object && <primitive key={object.uuid} object={object} />}
```

The `key` stays Task 6's `object.uuid`, unchanged. Every rebuild — part switch or slider
drag — is a fresh Group with a fresh uuid, so the primitive remounts exactly when `object`
changes and no `version` needs to be threaded into it.

Verify by looking at the geometry. If the remount fails, the GUI shows the new value and
`object` really is rebuilt, but the rendered mesh is stale — so any check that reads GUI
state, the URL, or the accessibility tree will pass while the viewport is wrong. Task 6
hit exactly this and only a screenshot caught it.

```tsx
      <div ref={guiHostRef} style={{ position: 'absolute', top: 12, right: 12 }} />
```

Extend `onSave` to write the sidecar too:

```ts
  async function onSave() {
    const params = paramsRef.current
    if (!object || !params) return
    setStatus({ part, text: 'saving…' })
    try {
      const mesh = await saveGroupToRepo(object, part)
      const sidecar = await saveParamsToRepo(params, part)
      setStatus({
        part,
        text: `wrote ${mesh.path} (${mesh.bytes.toLocaleString()} bytes) + ${sidecar.path}`,
      })
    } catch (error) {
      setStatus({ part, text: error instanceof Error ? error.message : String(error) })
    }
  }
```

- [ ] **Step 3: Verify typecheck, lint, tests**

Run: `npm run check`
Expected: clean.

- [ ] **Step 4: Verify in the browser**

Read the actual port from the dev server's own output — do not assume 5173, it may be taken.

1. Navigate to `/_spike/parts?part=booster`
2. Screenshot — expect a lil-gui panel top-right with `radius`, `length`, `color`, `ribs`
3. Drag `ribs` up and screenshot — expect more rings on the tank, live. **Compare the two
   screenshots and count the rings.** A GUI that shows the new value while the mesh is
   unchanged is the exact failure the `key` above exists to prevent, and it passes every
   non-visual check. If the ring count did not change, the mesh is stale — that is a bug to
   fix, not an ambiguous result.
4. Drag `radius` and confirm the tank's width changes on screen too, so the check does not
   rest on one parameter.
5. Click **Save to repo**, expect a status line naming both `booster.glb` and `booster.params.json`
6. `ls public/models/parts/` — expect the sidecar file present
7. Reload the page — expect the GUI to come back with the saved `ribs` value, not the default,
   AND the tank on screen to show that many rings. The saved value reaching the GUI but not
   the geometry is the same stale-mesh failure at load time rather than drag time.
8. Switch to `capsule` and back to `booster`; confirm the booster still shows the saved
   `ribs` rather than reverting to the default, and that the capsule's own GUI has no `ribs`
   control (its params have no such field).

- [ ] **Step 5: Commit**

```bash
git add src/parts/Sandbox.tsx src/parts/builders/exportGlb.ts public/models/parts/
git commit -m "feat(parts): live lil-gui params with a saved params sidecar"
```

---

## Task 8: Full-stack assembly preview

> **Skipped (2026-12-25).** The flight view already shows the assembled stack.

**Files:**
- Create: `src/parts/AssemblyPreview.tsx`
- Modify: `src/sim/vehicle/mat3.ts` (add `quaternionFromMat3`)
- Modify: `src/render/Vessel.tsx` (import the moved helper, drop the local copy)
- Modify: `src/parts/Sandbox.tsx` (preview toggle)
- Test: `src/sim/vehicle/__tests__/mat3.test.ts` (extend, or create if absent)

**Interfaces:**
- Consumes: `resolvePartTransforms` from `src/sim/vehicle/aggregation.ts`, `PART_SPECS` (Task 5).
- Produces: `quaternionFromMat3(m: Mat3): [number, number, number, number]` exported from `src/sim/vehicle/mat3.ts`; `AssemblyPreview` component.

- [ ] **Step 1: Move quaternionFromMat3 into mat3.ts**

Cut the `quaternionFromMat3` function from `src/render/Vessel.tsx` (currently ~line 204) and add it to `src/sim/vehicle/mat3.ts`:

```ts
import { Matrix4, Quaternion } from 'three'

/** Row-major Mat3 → [x, y, z, w] quaternion. */
export function quaternionFromMat3(m: Mat3): [number, number, number, number] {
  const matrix = new Matrix4().set(
    m[0], m[1], m[2], 0,
    m[3], m[4], m[5], 0,
    m[6], m[7], m[8], 0,
    0, 0, 0, 1,
  )
  const q = new Quaternion().setFromRotationMatrix(matrix)
  return [q.x, q.y, q.z, q.w]
}
```

In `src/render/Vessel.tsx`, add it to the existing mat3 import and delete the local definition:

```ts
import { type Mat3, type Vec3, mat3MulVec, quaternionFromMat3 } from '../sim/vehicle/mat3'
```

If `Matrix4`/`Quaternion` are no longer used in `Vessel.tsx` after the cut, remove them from its `three` import — `noUnusedLocals` is on and will otherwise fail the typecheck.

- [ ] **Step 2: Write the failing test for the moved helper**

Add to `src/sim/vehicle/__tests__/mat3.test.ts` (create the file with this content if it does not exist):

```ts
import { describe, expect, it } from 'vitest'
import { quaternionFromMat3 } from '../mat3'

describe('quaternionFromMat3', () => {
  it('maps the identity matrix to the identity quaternion', () => {
    const q = quaternionFromMat3([1, 0, 0, 0, 1, 0, 0, 0, 1])
    expect(q[0]).toBeCloseTo(0)
    expect(q[1]).toBeCloseTo(0)
    expect(q[2]).toBeCloseTo(0)
    expect(q[3]).toBeCloseTo(1)
  })

  it('maps a 180° rotation about Z to (0, 0, 1, 0)', () => {
    const q = quaternionFromMat3([-1, 0, 0, 0, -1, 0, 0, 0, 1])
    expect(Math.abs(q[2])).toBeCloseTo(1)
    expect(q[3]).toBeCloseTo(0)
  })
})
```

- [ ] **Step 3: Run tests**

Run: `npx vitest run src/sim/vehicle/__tests__/mat3.test.ts && npm run typecheck`
Expected: PASS and clean.

- [ ] **Step 4: Build the assembly preview**

Create `src/parts/AssemblyPreview.tsx`:

```tsx
import { useEffect, useMemo, useState } from 'react'
import { PART_SPECS, type PartId } from './builders/assemblies'
import { resolvePartTransforms } from '../sim/vehicle/aggregation'
import { quaternionFromMat3 } from '../sim/vehicle/mat3'

/**
 * The three parts stacked as flown.
 *
 * Placement comes from resolvePartTransforms — the same pure helper Vessel and
 * the physics aggregation use — fed the `parts` array straight out of
 * two-stage-ascent.json. Reusing it (rather than reimplementing attach-point
 * math) is what makes the preview's proportions and seams truthful.
 */
export function AssemblyPreview() {
  const [parts, setParts] = useState<Parameters<typeof resolvePartTransforms>[0] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch('/data/scenarios/two-stage-ascent.json')
        if (!response.ok) throw new Error(`scenario fetch failed (${response.status})`)
        const scenario = (await response.json()) as {
          vehicles?: Array<{ parts?: Parameters<typeof resolvePartTransforms>[0] }>
        }
        const loaded = scenario.vehicles?.[0]?.parts
        if (!loaded) throw new Error('two-stage-ascent has no vehicle parts')
        if (!cancelled) setParts(loaded)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const placed = useMemo(() => {
    if (!parts) return []
    const transforms = resolvePartTransforms(parts)
    return parts
      .filter((part) => part.active)
      .flatMap((part) => {
        const transform = transforms.get(part.instanceId)
        // defId doubles as the builder key for the two-stage-ascent craft.
        const spec = PART_SPECS[part.defId as PartId]
        if (!transform || !spec) return []
        return [
          {
            instanceId: part.instanceId,
            position: transform.position,
            quaternion: quaternionFromMat3(transform.rotation),
            object: spec.build(spec.defaults as never),
          },
        ]
      })
  }, [parts])

  if (error) return null

  return (
    <group>
      {placed.map((part) => (
        <group
          key={part.instanceId}
          position={[part.position[0], part.position[1], part.position[2]]}
          quaternion={[part.quaternion[0], part.quaternion[1], part.quaternion[2], part.quaternion[3]]}
        >
          <primitive object={part.object} />
        </group>
      ))}
    </group>
  )
}
```

- [ ] **Step 5: Add the preview toggle to the sandbox**

In `src/parts/Sandbox.tsx`:

```ts
import { AssemblyPreview } from './AssemblyPreview'
```

Add state and a button, and swap the canvas contents. Assembly mode pulls the camera back — the stack is ~25 m tall against a single ~12 m part:

```tsx
  const [assembly, setAssembly] = useState(false)
```

```tsx
        <button
          onClick={() => setAssembly((on) => !on)}
          style={{ marginTop: 8, marginLeft: 8, padding: '8px 14px', cursor: 'pointer' }}
        >
          {assembly ? 'Single part' : 'Assembly'}
        </button>
```

In the canvas:

```tsx
        {assembly ? <AssemblyPreview /> : object && <primitive object={object} />}
```

Disable saving in assembly mode — baking is per part. Change the Save button to:

```tsx
        <button
          onClick={() => void onSave()}
          disabled={assembly}
          title={assembly ? 'Switch to a single part to bake' : undefined}
          style={{ marginTop: 8, marginLeft: 8, padding: '8px 14px', cursor: assembly ? 'not-allowed' : 'pointer' }}
        >
          Save to repo
        </button>
```

Widen the camera far plane and start distance so the stack fits:

```tsx
      <Canvas camera={{ position: [18, 12, 24], near: 0.01, far: 400, fov: 45 }} gl={makeWebGPURenderer()}>
```

- [ ] **Step 6: Verify the full suite**

Run: `npm run check`
Expected: clean.

- [ ] **Step 7: Verify in the browser**

1. Navigate to `http://localhost:5173/_spike/parts`
2. Click **Assembly**, screenshot to `logs/task8-assembly.png`
3. Expect: booster at the bottom, upper stage above it, capsule on top, stacked along one axis with no overlap or gap; each stage's nozzle visible at its own aft end
4. Cross-check against `logs/task4-baked.png` — the stack order and proportions must match the flown craft
5. Confirm **Save to repo** is disabled in assembly mode and re-enables in single-part mode

- [ ] **Step 8: Commit**

```bash
git add src/parts/AssemblyPreview.tsx src/parts/Sandbox.tsx src/sim/vehicle/mat3.ts src/sim/vehicle/__tests__/mat3.test.ts src/render/Vessel.tsx
git commit -m "feat(parts): full-stack assembly preview reusing resolvePartTransforms"
```

---

## Task 9: Update the parts README and close out

**Files:**
- Modify: `src/render/README.md` or create `src/parts/README.md`
- Modify: `docs/superpowers/specs/2026-07-06-vehicle-part-meshes-design.md` (status note)

- [ ] **Step 1: Document the authoring loop**

Create `src/parts/README.md`:

```markdown
# Vehicle Parts

Procedural builders that bake to committed `.glb` assets, plus the sandbox used
to sculpt them.

## Authoring loop

1. `npm run dev`, open `/_spike/parts?part=booster`
2. Drag the lil-gui sliders until it looks right
3. **Save to repo** — writes `public/models/parts/<id>.glb` and `<id>.params.json`
   through the dev-only write endpoint (`vite/devWritePlugin.ts`)
4. Reload `/mission/two-stage-ascent` and press `m` to see it in flight
5. Commit the `.glb` and `.params.json` alongside any builder change

**Assembly** toggles a stacked preview of all three parts, placed by the same
`resolvePartTransforms` the game uses. Baking is per part, so Save is disabled
there.

## Conventions

- Length runs along local **+Z**, geometry centered at the origin
- Engine nozzle exit sits at the **−Z** end
- Units are metres

## Failure mode

A part whose `meshId` has no committed `.glb` renders its `PartShape` primitive
instead — see `PartMeshBoundary` in `src/render/`. The dev server returns a real
404 for missing part meshes so this reads as "not found" rather than a JSON
parse error.
```

- [ ] **Step 2: Mark the superseded spec**

Add directly under the title of `docs/superpowers/specs/2026-07-06-vehicle-part-meshes-design.md`:

```markdown
> **Superseded in part** by
> [2026-07-30-vehicle-parts-authoring-design.md](2026-07-30-vehicle-parts-authoring-design.md):
> the manual "export, then move the .glb into public/models/parts/" step is
> replaced by a dev-only write endpoint, and a part with a `meshId` but no
> committed asset now degrades to its primitive instead of black-screening the
> flight view.
```

- [ ] **Step 3: Final verification**

Run: `npm run check`
Expected: clean.

Then confirm the success criteria from the spec:

```bash
ls -la public/models/parts/          # 3 .glb + 3 .params.json
git status --short                   # clean after commit
```

- [ ] **Step 4: Commit**

```bash
git add src/parts/README.md docs/superpowers/specs/2026-07-06-vehicle-part-meshes-design.md
git commit -m "docs(parts): authoring loop README; note what supersedes the 07-06 spec"
```

---

## Self-Review

**Spec coverage:**

| Spec requirement | Task |
|---|---|
| Missing/corrupt mesh degrades to `PartShape` | 3 |
| One-click bake into the repo | 4 |
| Real 404s for `/models/parts/*` | 2 |
| Allowlisted path resolver, unit tested | 1 |
| Dev-only by construction (`apply: 'serve'`) | 2 |
| Builders promoted out of `spike/` | 5 |
| `PART_SPECS` with introspectable defaults | 5 |
| Part switcher, URL state | 6 |
| lil-gui live params | 7 |
| Params sidecar | 7 |
| Assembly preview via `resolvePartTransforms` | 8 |
| Save disabled in assembly mode | 8 |
| Baked craft visible in flight, screenshotted | 4 |
| Phase 1 stop-and-look gate | 4, Step 7 |
| `npm run check` clean | every task |

**Deviation from the spec, called out:** the spec's testing section proposed a jsdom error-boundary render test. This repo has no jsdom environment or component-testing library, and adding one is out of scope for this plan, so Task 3 covers the boundary's contract with a static unit test and verifies the actual degradation in the browser (Task 3 Step 7, Task 4 Step 5). Flagged rather than silently dropped.

**Type consistency:** `resolveWritePath` returns `{ ok, relative }`/`{ ok, reason }` in Tasks 1 and 2. `saveGroupToRepo`/`saveParamsToRepo` both return `{ path, bytes }` in Tasks 4, 7. `PartId`, `PART_IDS`, `PART_SPECS`, `PartSpec.build`, `PartSpec.defaults` are defined in Task 5 and consumed with those exact names in 6, 7, 8. `quaternionFromMat3` keeps its `Vessel.tsx` signature when it moves in Task 8.

**Placeholder scan:** no TBD/TODO; every code step carries the actual content.
