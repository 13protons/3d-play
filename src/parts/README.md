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
   drag follow them; mass and fuel capacity stay as in `src/data/partCatalog.ts`)
5. Commit the `.glb` and `.params.json` alongside any builder change

## Conventions

- Length runs along local **+Z**, geometry centered at the origin
- Engine nozzle exit sits at the **−Z** end
- Units are metres

## Ships

A ship is a file of its own, `public/data/ships/<id>.json`, and a mission names it with `"ship": "<id>"`.
It holds only what was chosen when building:

- Every part but the first names the part it hangs on (`on`), the face there (`at`) and its own face (`by`), and
  is listed after that part. The first part may be any; the one with a `crew` in the catalogue flies to the end.
- On a tank's wall, `at` is `side`, with `angle` (degrees round it from +X) and `height` (metres up from its middle).
- `turn` is degrees about the joint, and `fuel` is kilograms in a tank that is not full.
- Positions, weight and total fuel are worked out by `src/data/ship.ts`, so don't write them down.
- `rotation`, a quaternion, is for a first part that does not stand upright. The ship's nose is along +Z.
- Stages are worked out too. Decouplers part a ship into sections; those farthest from the crew drop first, and an
  engine lights once nothing farther out hangs on its section. It burns only the fuel of its own section.
- To differ from that, an engine can have `lights` and a decoupler `cuts`, both a stage counted from 0. So a
  booster and the engine above it can burn together, and side boosters can drop at different times.
- `format` is raised when older files would be read wrongly. Upgrade those in `ship.ts`.

The workshop (`/_spike/parts?part=workshop`) writes the same format, and keeps a player's ships in the browser. To
add one to the game, put it in `public/data/ships/` and in `BUILT_IN_SHIPS` (`src/state/shipStorage.ts`).

Ships name parts by id, so never rename or delete a part in the catalogue.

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
| Interstage | not kept | 224 | 96 |
| Upper engine | not kept | 2,732 | 316 |
| Short tank | not kept | 384 | 60 |
| Decoupler ring | not kept | 208 | 48 |
| Crew pod | not kept | 530 | 144 |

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
- The mission *Mercury Kit, Orbit* flies them all. The interstage takes the upper engine by the underside of its
  mounting ring, so the engine hangs inside it.

`first-stage` on the page stacks the tank on the engine, to check the joint.

## The launch pad

Made in Blender by `scripts/parts/launch_pad.py`, which says how to build it at its top, and drawn by
`src/render/LaunchPad.tsx`. It is not a part: it has files of its own in `public/models/`, and wears the planet's
material, so it holds no metal, roughness or normals.

- **Near:** `launch-pad.glb`, 2,375 triangles, one draw call. One 1K texture for everything, and one of plain concrete
  laid over it in metres.
- **Far:** `launch-pad-far.glb`, 280 triangles and a 512 texture, from 300 m away. Its tower has solid legs and
  floors, as pictures of lattice thin out to nothing from afar.
- The sizes of its concrete repeat `BLOCK` and `SLAB` in `src/sim/terrain/launchPad.ts`: change both together. What
  stands on the deck has no collision. The script stops if anything over the ring comes within 4.75 m of the middle.

## Joining parts

`src/sim/vehicle/joints.ts` has the rule: two faces hold where they touch and lie flat against each other, however the part is turned about the joint. A part's faces (`attachPoints`) and round `wall` are in the catalogue. Try them at `/_spike/parts?part=workshop`: the markers turn green where the part would stick, and red where it is not flat.

## KTX2 textures, measured

Textures are WebP, which is small to download but fills the graphics card unpacked. KTX2 stays packed there. The booster engine and large tank together, with smaller copies for distance included:

- **WebP (now):** 382 KB to download, 18.2 MB on the card.
- **KTX2, ETC1S at quality 255:** 601 KB, 2.3 MB where the card takes ETC2 (Macs, phones), 4.5 MB where it takes BC7 (most PCs). Side by side we saw no difference, normals included. At quality 128 it is 396 KB.
- **KTX2, UASTC:** 1.8 to 2.4 MB, 4.5 MB on the card. Closer to the source than we need.

Sizes on the card are worked out, not read from it. The decoder is another 245 KB, once. Textures are shared, so this grows with the kinds of part, not with their number. Before using it: `useGLTF` and the loader in `src/sim/aero/shapes.ts` both need a `KTX2Loader`, or the craft loses its measured air.
