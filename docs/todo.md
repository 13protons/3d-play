# Todo

Running list, most important first. Tick items off or delete them as they land.
The longer-term plan is in [`notes/playable-roadmap.md`](../notes/playable-roadmap.md);
editor and rendering work have their own `*-followups*.md` files in this folder.

## Next

- [ ] **Fly the Moon mission by hand.** So far only a script has flown it. Note where it gets confusing or tedious.
- [ ] **Make the Moon pass estimate allow for burn time.** It treats a burn as instant, but leaving Earth takes nearly two minutes. A planned 224 km pass came out at about 5,700 km. (`src/sim/orbital/encounter.ts`)
- [ ] **Moon terrain with relief, landing legs, and tipping over.**
- [ ] **Vehicle builder.**

## Smaller

- [ ] Show the closest approach without a maneuver node, so you can check your course while coasting.
- [ ] Show the closest approach to more than the current body's moons (returning to Earth, other planets). It also looks only 30 days ahead. (`src/ui/HUD.tsx`)
- [ ] Throttle up automatically at burn start. Cutoff is already automatic.
- [ ] Derive part mass, inertia and tank capacity from size. Resizing a part changes only stacking, clearance and drag. (`src/sim/vehicle/partSizing.ts`)
- [ ] A craft that can fly the whole trip from the launch pad: needs about 15 km/s, the lifter has about 11.5.
- [ ] Reentry heating.
- [ ] Run `npm run check` and `npm run build` on pull requests. GitHub has no checks today.
- [ ] Browsers without WebGPU get a black daytime sky. The atmosphere shaders are WebGPU-only. (`src/render/sky/atmosphere.ts`)
- [ ] The haze treats the ground as a smooth sphere. Use the real distance once terrain has relief. (`src/render/sky/atmosphere.ts`)
- [ ] Only the planet you are at gets the full atmosphere; others keep the simple rim glow.

## Watch for

- [ ] Browser tab crash: seen once (2026-12-25) loading `/mission/two-stage-ascent` during a hot reload. Several later loads were fine. Cause unknown.
- [ ] Two-stage ascent to orbit in the browser. It reaches orbit in the physics worker alone (1,961 m/s left), but the only full browser attempt was badly piloted and didn't make it.
