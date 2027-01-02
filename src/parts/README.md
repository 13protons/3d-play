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

Each part comes in up to three versions:

| Part | High | Light | Far |
|---|---|---|---|
| Booster engine | 68,492 triangles | 3,284 | 372 |
| Large tank | not kept | 544 | 96 |

- **High** is for reference and close-up pictures, and not shipped: `scripts/parts/high/`. The engine's is its first
  design, with spokes, hoses and real bolts. The script has since dropped those, so it can't build this file again:
  keep it.
- **Light** is for flight: `public/models/parts/<id>.glb`. It has the looks of a fuller model baked into its textures.
  That model is made by the same script and not saved.
- **Far** is for distant views: `<id>-far.glb`, built by `build.py -- <name> far` from `build_far` in the part's script.
  It keeps only the outline, with textures of 256 and no normals. Meant for when a metre is under about 14 pixels, which
  is 80 m away on a screen 1080 pixels high with the 50° flight camera. To be settled by watching a whole rocket
  cross that distance. One distance for all parts, so a rocket changes as a whole.
- A part's weight, thrust, attach points and strength are in `src/data/partCatalog.ts`. Give a new part its entry there, with `farMeshId` to switch to the far model beyond 80 m.
- The mission *Mercury Kit, First Stage* flies the parts made so far.

`first-stage` on the page stacks the tank on the engine, to check the joint.
