# Earth data

An invented planet, made once with [Neural Earth](https://github.com/dunkean/neural-earth) from seed 1969. Only finished maps are kept here.

- `terrain/`: heights in layers, 30 m apart near the launch pad and coarser elsewhere.
- `rivers.bin`, `lakes.bin`: rough courses and circles, which the terrain server (`src/sim/terrain/rivers.ts`) bends and carves.
- `textures/surface.webp`, `textures/relief.webp`: colour, slopes and shallow sea for the ground drawn from afar.

## Rebuilding

The world and the detailed tiles (about 420 MB) are not in the repo. They are in `3d-play-earth-source`, a folder beside the
repo on the machine that made them; its README says how they were made. With `$S` as that folder, from the repo root:

    python3 scripts/earth-maps/prepare.py $S/world-first-export 8 98.7 44.475 -69.135 grids
    python3 scripts/earth-maps/areas.py make $S/tiles <Neural Earth's tile command>   # only after changing areas.svg
    python3 scripts/earth-maps/areas.py shares $S/tiles
    node scripts/earth-maps/buildEarthMaps.mjs grids $S/tiles built                   # then replace terrain/ with built/
    node scripts/earth-maps/rivers.mjs $S/world 99.1045208669522 public/data/bodies/earth/rivers.bin
    node scripts/earth-maps/lakes.mjs $S/world 99.1045208669522 public/data/bodies/earth/lakes.bin
    node scripts/earth-maps/planetHeights.mjs heights.f32 8192 0 4096                 # or in parts at once, by rows
    python3 scripts/earth-maps/planetPicture.py $S/world 99.1045208669522 heights.f32 public/data/bodies/earth/textures

Keep the order, as each step reads what the ones before it made. After a change to how the terrain server makes ground, raise
`GENERATOR_VERSION` in `src/sim/terrain/ground.ts`, run it again from `lakes.mjs` on, and check that every mission still starts on
level dry ground.
