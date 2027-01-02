# Todo

Running list, most important first. Tick items off or delete them as they land.
The longer-term plan is in [`notes/playable-roadmap.md`](../notes/playable-roadmap.md);
editor and rendering work have their own `*-followups*.md` files in this folder.

## Next

- [ ] **Fly the Moon mission by hand.** So far only a script has flown it. Note where it gets confusing or tedious.
- [x] **Moon terrain with relief.** Results: [`the plan`](superpowers/plans/2026-12-27-moon-terrain.md#results)
- [ ] **Landing legs, and tipping over.**
- [ ] **Vehicle builder.**

## First pass on every feature

A rough version of each comes before more depth on any one, and all of them share one frame budget.

- [x] **Water that looks like water:** sun, ripples, movement, depth.
- [x] **Aerodynamics.** Forces measured from the craft's shape, and fins (`src/sim/aero`)
- [ ] **Live aerodynamics of craft that players design from parts.**
- [ ] **Audio:** spatial sound effects, and music. Flight has effects, heard part by part (`src/audio/craftSound.ts`); sounds and music can be tried in the Listening Room (`/_spike/audio`). Left: music in flight (Affirmations for launch, streamed and not unpacked whole, and mixed as in the Listening Room: it blends with the engine at first and is revealed past Mach 1, Clair de lune and Gymnopédie No. 1 once in orbit, Drift between worlds; something for tension is still missing). Sources are credited in `CREDITS.md`, shown at `/credits`.
- [ ] **Menu and mission UI refactor.**
- Parked until then: [`Earth terrain`](earth-terrain-followups-2026-12-31.md)

## Smaller

- [ ] Show the closest approach to more than the current body's moons (returning to Earth, other planets). It also looks only 30 days ahead. (`src/state/transferPlan.ts`)
- [ ] Throttle up automatically at burn start. Cutoff is already automatic.
- [ ] Derive part mass, inertia and tank capacity from size. Resizing a part changes only stacking, clearance and drag. (`src/sim/vehicle/partSizing.ts`)
- [ ] A craft that can fly the whole trip from the launch pad: needs about 15 km/s, the lifter has about 11.5.
- [ ] Parts that break or detach when hit too hard, as in KSP. Landing is then just hitting softly enough that nothing breaks, replacing the 10 m/s rule (`LANDING_SPEED_THRESHOLD`). Heating can use the same idea. The crash and decoupling sounds already take a list of parts.
- [ ] Reentry heating.
- [ ] Run `npm run check` and `npm run build` on pull requests. GitHub has no checks today.
- [ ] Browsers without WebGPU get a black daytime sky. The atmosphere shaders are WebGPU-only. (`src/render/sky/atmosphere.ts`)
- [ ] The haze treats the ground as a smooth sphere. Use the real distance once terrain has relief. (`src/render/sky/atmosphere.ts`)
- [ ] Only the planet you are at gets the full atmosphere; others keep the simple rim glow.
- [ ] Render interesting crashes: explosion, debris, dust.
- [ ] Vehicle realism pass: self-shading looks off.
- [ ] Tile limits and the distances at which ground is forgotten depend on each other, but only comments say so. (`src/state/contactGround.ts`, `src/sim/vehicle/terrainContact.ts`)
- [ ] Old and new ground can mix if the terrain worker restarts while the maps cannot be fetched. (`src/sim/terrain/ground.ts`)
- [ ] A craft leaving the ground at 300 m/s can pass through a ridge under about 4 m wide. (`src/sim/vehicle/terrainContact.ts`)
- [ ] ALT on the Earth pad reads 11 m at rest, as it is measured from the centre of mass. (`src/ui/flightReadout.ts`)
- [ ] Holding Enter on a focused STAGE button may stage more than once. (`src/ui/HUD.tsx`)
- [ ] The craft's shadow has corners over uneven ground. (`src/render/craftShadow.ts`)
- [ ] Bursts of new terrain can take more than 3 ms of a frame.

## Watch for

- [ ] Browser tab crash: seen once (2026-12-25) loading `/mission/two-stage-ascent` during a hot reload. Several later loads were fine. Cause unknown.
- [ ] Two-stage ascent to orbit in the browser. It reaches orbit in the physics worker alone (1,961 m/s left), but the only full browser attempt was badly piloted and didn't make it.
