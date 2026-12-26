# One scattering atmosphere for the vehicle view

Status: **Approved**, 2026-12-25. Replaces the `?atmo=lut` spike on
`spike/atmosphere-lut`.

## Why

The climb from pad to orbit is the moment that sells the game, and its sky is assembled from
three unrelated approximations: a coloured dome, a horizon-glow shell and a tint on the ground.
They don't agree with each other. You see a hard-edged blue band at 12–40 km, stars through the
daytime atmosphere at 110 km, a flat pink sunset, and almost no haze on the ground.

Earlier physically based attempts looked better but cost too much (28 fps for the per-pixel
version, 50–94 ms frames for the library version). The spike looks right and fits the budget.

## Goals

- One model for sky, horizon and ground haze, from the pad to orbit, on by default.
- At most **1.5 ms per frame** more than the old sky at 2592×1500, in every test view.
- Earth, Mars and Venus each look like themselves.
- Engine flames and other glowing things are never hazed over.

## Not included

Clouds, reentry glow, gas giants, terrain relief, and any change to the orbital map's look.

## Approaches considered

| Approach | Trade-off |
|---|---|
| **Small lookup textures (picked, tried in the spike)** | Most work happens in tiny textures, so cost barely depends on resolution. We own about 400 lines of shader code. |
| The `@takram/three-atmosphere` library | More accurate, but its WebGPU version is a work in progress, and an earlier version caused multi-second stalls and conflicts with our depth buffer. |
| Tune the existing dome and glow | Cheapest, but three separate approximations can't be made to agree at every altitude. |

## Design

### How it works

1. Two small textures are computed once per planet: how much sunlight survives the air, and how
   much light bounces around in it.
2. Two more are computed each frame for the camera's altitude and the sun's angle: the light the
   air adds in every direction, and how much it blocks.
3. A final step combines them with the scene: `scene × blocked + added`.
4. Flames are drawn in their own pass and added after step 3.

The spike's shader maths carries over unchanged.

### Code changes

- `src/spike/atmosphereLut.ts` becomes `src/render/sky/atmosphere.ts`, without the `?atmo` and
  `?exp` URL switches. Exposure becomes a constant, 1.2 unless you prefer another value.
- `RenderPipeline` always builds it for a vehicle whose parent body has an atmosphere, and
  rebuilds it when the parent changes.
- **Deleted:** the dome in `VehicleSky` (its stars stay), `AtmosphereLimb`, the
  unused `AtmosphereShell` and `atmosphereScatter`, and the `sky`, `sunIntensity`, `viewSamples`
  and `lightSamples` settings that only they read.
- The ground's `'haze'` rim goes from the vehicle view but stays on the orbital map, which uses the
  same tiles. Its colour becomes one `hazeColor` setting.
- The planet you are at has no rim. **Other planets keep theirs**: the spike wrongly removes it
  from all of them, so Earth seen from the Moon would lose its blue edge.
- The flight-debug lines are checked, and moved to the flame pass if they are hazed.

### Planet data

The spike hardcodes Earth's clear-air values and ozone. These move into each planet's
`atmosphere.json`, with one new optional `absorption` block (colour, centre height, width).
Earth uses it for ozone.

Mars and Venus need new numbers. Today Mars has Earth's air density, and its dust scatters all
colours equally, so it comes out grey. Dust gets a per-colour value so Mars can be butterscotch by
day and bluish near a setting sun. Venus should be a dim, uniform ochre at the surface. If the
physical model can't produce Mars's blue sunset with plausible numbers, the daytime colour takes
priority and the sunset is recorded as a known gap.

### Specks between ground tiles

Neighbouring tiles of different detail don't share edge points, which leaves hairline gaps. Each
tile gets a **skirt**: a short strip hanging down from its edge that fills the gap. This also
fixes the orbital map, and terrain relief will need it anyway. It adds up to 50% more triangles
per tile (128 to 192), so the cost is measured before and after.

### Limits and failures

- **Smooth ground:** haze assumes a smooth sphere. That matches today's terrain. When mountains
  land, haze must use the real distance. A code comment will mark the place.
- **No WebGPU:** the shaders are WebGPU-only. On the older graphics fallback the atmosphere is
  skipped, leaving a black sky but a working game. The README already asks for WebGPU.
- **Bad planet data:** a body with no atmosphere file gets no atmosphere, as now.

## Checks

**Automated**
- Every planet's atmosphere file has valid numbers.
- Earth's numbers, integrated in the test, leave an overhead sun near white and a horizon sun
  deep red.
- Skirts cover the gap between neighbouring tiles of different detail.

**In the browser**
- Flames draw whole against sky, horizon and ground, and the craft still hides them.
- The six Earth views, plus surface, mid-altitude and low-sun views on Mars and Venus.
- A complete moving ascent, including the pad and staging, with no visible steps or flicker.
- The Moon: black sky, all stars, and Earth with its blue edge.
- The orbital map matches its current look.
- Frame cost against the 1.5 ms limit, and no visible stall when the textures are first computed.

## Order of work

1. Move the spike into place, on by default, with planet data in the files.
2. Delete the old sky code and restore the rim on other planets.
3. Add tile skirts.
4. Tune Mars and Venus.
5. Run the full checks.

Each step is its own commit and leaves the game working.
