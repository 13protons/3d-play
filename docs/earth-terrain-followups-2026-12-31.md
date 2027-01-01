# Earth terrain follow-ups

Parked on 2026-12-31, after hills, rivers, lakes, the launch pad and a first pass on water.
Other features get their first pass before this list is picked up again; see [`todo.md`](todo.md).
It was built as a series of tests, without a design doc. Write one before building much more on it.

**The rule for all of it:** scripts develop the world's layers ahead of time (`scripts/earth-maps/`),
the terrain server adds detail and places models (`src/sim/terrain/`), and the view only draws what it is sent.
Aim for good frame times at p90 to p95, not p99.

## Next features

- [ ] Snow by height and temperature. Today's patches come from the map and look blobby from a few hundred km up.
- [ ] Ground materials by biome. Ground near the camera is plain green, and every lake has a sandy beach, even in the cold.
- [ ] Plants and rocks, placed per tile by the terrain server.
- [ ] Streams into and out of small lakes.
- [ ] Water that craft can sink or float in. It is solid today.
- [ ] Water beyond the first pass: waves with height, foam at shores, rivers that flow downstream, reflections of hills and craft.

## Speed

- [ ] Each Earth view may hold 2,000 tiles, about 170 MB of memory and as much again on the graphics card. Try fewer on small machines.
- [ ] A new mountain view takes about 12 s to reach full detail. Ask for the tiles in view first, then consider Rust/WASM for the generator.
- [ ] Time fast low flights again with the 2,000-tile limit.

## Looks wrong

- [ ] Flat 480 m facets show where the map is coarse, and some creases between hills are too steep.
- [ ] The pad casts no shadow, its shaded sides are nearly black, and the orbital view does not draw it.
- [ ] Low flight paths can vanish inside the raised ground of the orbital view.
- [ ] Lakes are denser near the pad, which may show from high orbit. Only checked from 15 and 250 km up.

## Correctness

- [ ] A craft that flies into the flame trench lands on thin air: the whole deck counts as solid.
- [ ] Planets other than Earth still spin backwards.
- [ ] The scene editor's default orbit goes against Earth's spin, and scenes saved before the spin was fixed swap day and night.

## Upkeep

- [ ] One command that rebuilds the whole planet. Every step is run by hand today; see [its README](../public/data/bodies/earth/README.md).
- [ ] Keep a second copy of the planet's source files (about 420 MB). They are on one machine, outside the repo.
- [ ] Ship finished maps only, never code from World Orogen (GPL-3.0) or Neural Earth (no overall licence).
- [ ] A step of 1 to 9 m remains in the ground at a few waters: random probes found 17 of about 50,000, mostly where a steep river bends back close to itself.
