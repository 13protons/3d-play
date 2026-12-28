# Todo

Running list, most important first. Tick items off or delete them as they land.
The longer-term plan is in [`notes/playable-roadmap.md`](../notes/playable-roadmap.md);
editor and rendering work have their own `*-followups*.md` files in this folder.

## Next

- [ ] **Fly the Moon mission by hand.** So far only a script has flown it. Note where it gets confusing or tedious.
- [x] **Moon terrain with relief.** Results: [`the plan`](superpowers/plans/2026-12-27-moon-terrain.md#results)
- [ ] **Landing legs, and tipping over.**
- [ ] **Vehicle builder.**

## Smaller

- [ ] Show the closest approach to more than the current body's moons (returning to Earth, other planets). It also looks only 30 days ahead. (`src/state/transferPlan.ts`)
- [ ] Throttle up automatically at burn start. Cutoff is already automatic.
- [ ] Derive part mass, inertia and tank capacity from size. Resizing a part changes only stacking, clearance and drag. (`src/sim/vehicle/partSizing.ts`)
- [ ] A craft that can fly the whole trip from the launch pad: needs about 15 km/s, the lifter has about 11.5.
- [ ] Reentry heating.
- [ ] Run `npm run check` and `npm run build` on pull requests. GitHub has no checks today.
- [ ] Earth launches run against every orbit's direction; settle in stage 2.
- [ ] A crash draws the craft up to hundreds of metres off, and a wrong GROUND, for one frame. (`src/sim/curves.ts`, `evaluateCurve` past `t1`)
- [ ] Browsers without WebGPU get a black daytime sky. The atmosphere shaders are WebGPU-only. (`src/render/sky/atmosphere.ts`)
- [ ] The haze treats the ground as a smooth sphere. Use the real distance once terrain has relief. (`src/render/sky/atmosphere.ts`)
- [ ] Only the planet you are at gets the full atmosphere; others keep the simple rim glow.

## Watch for

- [ ] Browser tab crash: seen once (2026-12-25) loading `/mission/two-stage-ascent` during a hot reload. Several later loads were fine. Cause unknown.
- [ ] Two-stage ascent to orbit in the browser. It reaches orbit in the physics worker alone (1,961 m/s left), but the only full browser attempt was badly piloted and didn't make it.
