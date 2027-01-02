# Vehicle Parts

Procedural builders that bake to committed `.glb` assets, plus the sandbox used
to sculpt them.

## Authoring loop

1. `npm run dev`, open `/_spike/parts?part=booster`
2. Adjust the panel values until it looks right
3. **Save to repo** — writes `public/models/parts/<id>.glb` and `<id>.params.json`
   through the dev-only write endpoint (`vite/devWritePlugin.ts`)
4. Reload `/mission/two-stage-ascent` to see it in flight
   (flight reads the saved radius and length too: stacking, ground clearance and
   drag follow them; mass and fuel capacity stay as authored in the scenario)
5. Commit the `.glb` and `.params.json` alongside any builder change

## Conventions

- Length runs along local **+Z**, geometry centered at the origin
- Engine nozzle exit sits at the **−Z** end
- Units are metres

## Failure mode

A part whose `meshId` has no committed `.glb` renders its `PartShape` primitive
instead — see `PartMeshBoundary` in `src/render/`. The dev server returns a real
404 for missing part meshes, so this reads as "not found" rather than a parse error.

## The Mercury kit

Its models are made in Blender by `scripts/parts`, not in this page, which only shows them
(`/_spike/parts?part=booster-engine`). Change the script, then build it again; `build.py` and
`render.py` say how at their top.

Each part comes in up to three versions. For the booster engine:

| Version | File | Triangles | Textures | For |
|---|---|---|---|---|
| High | `scripts/parts/high/booster-engine.glb` | 68,492 | 2048 | Reference and close-up pictures. Not shipped. |
| Light | `public/models/parts/booster-engine.glb` | 3,284 | 1024 normals, 512 rest | Flight |
| Far | `public/models/parts/booster-engine-far.glb` | 372 | 256, no normals | Under about 130 pixels tall |

- **High** is the first design, with its spokes, hoses and real bolts. The script has since dropped those, so it
  can't build this file again: keep it.
- **Light** has the looks of a fuller model baked into its textures. That model is made by the same script and not saved.
- **Far** comes from `build_far` in the part's script (`build.py -- booster_engine far`). It keeps only the outline.
  130 pixels is 37 m away on a screen 1080 pixels high with the 50° flight camera.
- Nothing switches between light and far yet. That belongs in the shared parts catalogue.
