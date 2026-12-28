# Planetary terrain design

Status: approved 2026-12-27. Items marked **(proposed)** were filled in by the author and accepted with the design. The layered map model was approved the same day.

## Intent

Real ground on every solid body: worth looking at from orbit, detailed enough to choose a landing spot on, and solid enough to land, slide and tip over on. One system covers all of it, at steady frame rates.

### Goals

- Mountains, craters and coastlines that read well from orbit.
- Ground materials with their own colour and reflectance, so water, ice, rock and sand behave differently in sunlight.
- Many levels of detail, loaded by region as needed, with generated detail below what real data provides.
- What you see is what you hit: landing physics and the picture use the same ground.
- Fine detail is ready in time on a fast approach, not only when hovering.
- Terrain comes from a **terrain server** behind a clean boundary. It is a worker today and could be a cloud service with many clients later.
- Altitude readings mirror real ones: height by navigation, by air pressure, and over the ground.
- Room for biomes, plants and rocks later without rework.

### Non-goals for now

Cloud hosting, accounts, caves and overhangs, digging or craters made by crashes, weather, water you can float in, plants and rocks.

### Anti-goals

- Legs that float above or sink into the drawn ground.
- Visible popping, cracks, or stutter when detail changes.
- Lower render quality than today to pay for terrain.
- Physics that silently guesses because ground has not loaded.

## Approaches considered

| | Trade-off | |
|---|---|---|
| **A. Generated on the CPU in a worker** from real maps plus deterministic detail | One implementation, so the picture and physics agree. Speed limited by the CPU. | **Picked** |
| **B. Generated on the GPU** | Fastest, but physics needs a second copy that can disagree, and it could not move to an ordinary server. | |
| **C. Prebuilt tiles downloaded** | Most faithful, but huge, and detail stops where the data stops. | |

A rough benchmark of A (Node, Apple M2): a 33×33-point tile with hills and craters down to 4 m takes about 2.5 ms. An estimated 100–200 such tiles fill a view, so under half a second from nothing. It excludes real-map lookup and transfer.

The user chose the server boundary. It shapes A in one important way: **physics never calls the generator.** It cannot wait for an answer mid-step, least of all from a network. It is sent ground ahead of time, as `notes/06-environment-patches.md` already decided. This design replaces the orbital worker with the terrain server as the sender.

## The boundary

```
 flight + camera ──interest──▶ ┌────────────────┐ ──tiles──▶ renderer
                               │ TERRAIN SERVER │
 vehicle physics ──interest──▶ └────────────────┘ ──tiles──▶ vehicle worker
        (relayed by a thin client on the main thread)
```

**The server owns** body terrain definitions, source maps, generation, choosing which tiles answer a request, and the order they are sent in.

**The server does not know** about time, orbits, planet rotation, vehicles, rendering or three.js. Every position it receives or returns is fixed to the body: rotating with it, in metres from its centre. This is what lets one server answer many clients in different places at different times.

**Clients own** their loaded tiles, turning tiles into meshes or contact checks, and body rotation.

### Requests

A client keeps one interest per use and replaces it when it changes, a few times a second at most. Shape, not final names:

```ts
interface TerrainInterest {
  id: string                    // one per use: 'view', 'contact'
  revision: number              // replies to older revisions are ignored
  bodyId: string
  eye: Vec3                     // body-fixed metres
  /** Where the client expects to be, from its own trajectory prediction. */
  path: { position: Vec3; secondsAhead: number }[]
  /** Coarsen with distance until height error is under this many radians. */
  maxErrorRadians: number
  /** Finest level wanted within this many metres of the eye and of each path point. */
  finestWithin: number
  maxTiles: number
}

type TerrainRequest =
  | { type: 'describe'; bodyId: string }
  | { type: 'interest'; interest: TerrainInterest }
  | { type: 'cancel'; id: string }
  | { type: 'dropped'; keys: TileKey[] }
```

The view and contact interests use the same shape. Both set `finestWithin` around the craft, which is how the drawn ground under it comes to be the same tiles physics uses.

### Replies

```ts
type TerrainReply =
  | { type: 'body'; bodyId: string; version: string; referenceRadius: number
      lowest: number; highest: number; materials: Material[] }
  | { type: 'cover'; id: string; revision: number; tiles: TileKey[] }  // the set to use
  | { type: 'tile'; tile: TerrainTile }                                // most urgent first
  | { type: 'error'; id: string; revision: number; message: string }

interface TerrainTile {
  key: TileKey                  // body, terrain version, face, level, x, y
  heights: Float32Array         // metres above the body's reference radius
  parentHeights: Float32Array   // the parent level's surface at the same points, for blending
  materials: Uint8Array         // material id per point
  minHeight: number
  maxHeight: number             // a true ceiling, including all finer detail below
}
```

- Tiles are plain data: no meshes, no three.js types.
- `lowest` and `highest` bound the whole body. A client can always tell whether it might need ground it does not hold.
- The same key always means the same bytes, so tiles can be cached anywhere, including a CDN later. Changing a body's terrain changes its version.
- A tile is sent once per client unless the client says it dropped it.
- The client talks to a small transport interface. Today that is `postMessage`. A test runs client and server over a transport that serialises every message and adds delay, so nothing can come to depend on shared memory or instant replies.

## Ground model

`height(direction, smallestFeature)` is a sum of layers, stopped once features are smaller than asked for:

1. **Base map:** the whole body at low resolution, always loaded, and complete on its own. Bodies without data get a generated base.
2. **Sharper maps:** optional layers, each covering the whole body or only chosen areas, loaded by area as needed.
3. **Generated detail:** craters and roughness from the body's seed, starting where the data stops.
4. **Prepared sites:** flattened patches for launch pads.

### Map layers

Source maps are converted once, at build time, from whatever projection they come in to the same cube tiles the terrain uses. Nothing reads a latitude/longitude map at run time: at 80° latitude its pixels are squeezed about 6x east to west.

- **Six faces, evened out.** The poles sit in the middle of two faces and need no special case. The mapping gains a tangent warp (`tan(u·π/4)`), which cuts the area ratio between the largest and smallest cells from 5.1 to 1.4. Do this before any data is stored, because it moves every tile.
- **Heights are pixel grids.** Lookup is quick and costs the same however rough the ground is. Things with a definite shape are vectors: craters, and later coastlines, rivers and launch pads.
- **A sharper layer stores only its difference from the layer below** and fades to zero at the edge of its coverage, so a detailed region has no seam. Layers are sparse: an index lists the chunks that exist.
- **Generated detail starts where the real data stops, place by place.** A crater the map already shows is not generated again.
- **A tile waits for its map chunks.** It is never made from a coarser guess and changed later, because the same key must always mean the same bytes. The parent tile is drawn meanwhile. If a sharper chunk fails to load, the server reports an error and retries, and the parent stays.

Measured on NASA's Moon map (LOLA data in the CGI Moon Kit, https://svs.gsfc.nasa.gov/4720), compressed:

| Samples per face | Detail | Size |
|---|---|---|
| 256 | 10.7 km | 0.55 MB |
| 512 | 5.3 km | 2.1 MB |
| 1024 | 2.7 km | 7.5 MB |

These sizes are for full heights; differences were not measured. The kit's 16-bit files store half-metres with zero at 20,000, relative to 1,737.4 km. Ours is 1,737.0 km, so height = value / 2 − 10,000 + 400.

The Moon's current surface picture is invented and would not line up with real mountains. It is replaced by the kit's matching colour map at 4096×2048, about 3 MB.

The height function is deterministic, uses 64-bit coordinates, and lives in `src/sim/terrain/` with no dependency on rendering or workers.

**Materials** come from the same layers plus slope and height. A material is an albedo and a roughness. **(proposed)** Over water, height is the water surface, so there is no sea floor for now. Touching water follows the same rules as ground: gentle is a landing, fast is a crash. Base colour still comes from the body's surface image, and materials add close-up variation, roughness and water. Biomes later are rules over material, slope, height and latitude, so they need no change to tiles.

Bumps too small to affect a landing **(proposed: under about 0.5 m)** exist only in the ground shader.

## Choosing detail

The current cube-sphere quadtree selection stays, moves to the server, and gains three things:

- **Height error replaces tile size.** A flat plain needs fewer tiles than a crater rim at the same distance.
- **Time matters as well as distance.** For each point on the predicted path, a tile is wanted if it will be needed within the look-ahead **(proposed: 20 sim-seconds or 3 real seconds, whichever is longer)**. Tiles are sent by how soon they are needed, coarse before fine. A fast impact course sharpens its impact point; a fast flyby stays coarse because it never gets near.
- **Fixed budgets** for tiles held, generation time and uploads per frame. When over budget, detail falls evenly and the ground stays complete.

## Drawing

- The client draws the best complete set it holds. A parent stays until all four children have arrived, so there are never holes.
- Each point blends between its own height and `parentHeights` with distance, which hides level changes. Around the craft the blend is always fully fine, so legs meet the drawn ground.
- One mesh per tile, sharing one material and index buffer. A new tile no longer rebuilds the whole surface, and each tile has its own origin for precision near the ground.
- Skirts stay as the guard against cracks.
- Terrain is drawn whenever the body is large enough on screen, in both views. Today's craft view falls back to a smooth ball above about 350 km over the Moon, which would pop.
- The camera stays above the terrain, not above the reference sphere. Low ground would otherwise lift it kilometres away from the craft.
- Lighting uses the slope of the ground instead of a smooth ball, keeping the existing eclipse shading, plus a roughness-based sun highlight for water and ice.
- **(proposed)** Long shadows from hills near sunrise and sunset come after slope lighting, as a separate step, since they cost more.
- **Light curve:** bodies without air get realistic light falloff, starting with the Moon, so relief shows across the day side. Today's curve reaches full brightness once the sun is about 30° up, which would hide it. Other bodies keep today's look in stage 1.
- The haze uses real ground distance.

## Landing physics

- The vehicle worker holds contact tiles and nothing else: no generator, no maps.
- Its interest covers the craft's footprint at the finest level under the predicted path, and coarser ground around it for the height reading.
- **Above the body's `highest` it does no ground checks,** nor above the `maxHeight` of the tile it holds there. Below that, it sweeps the craft's path for the step against the tile's triangles, the same triangles that are drawn. Sweeping means a fast craft cannot pass through a ridge between steps.
- **If ground is needed and missing, the sim clock waits** and the HUD says terrain is loading. It never guesses. The check happens before the orbital worker is told to advance, because by the time the vehicle worker runs the planets have already moved.
- **Warp is limited near terrain (proposed: 10x within 10 km of the body's highest ground, for craft in flight),** using the existing warp-limit table. Today's 1000x there can cover 28 km of ground in one frame, which no look-ahead could keep up with.
- `path` needs a short, timed prediction that continues below the reference radius. The existing orbit prediction has no times and stops at that radius.
- The worker needs each body's `rotationPhase`, which it lacks today, and must use the same body-fixed transform as the renderer.
- Contact uses the real ground normal. Landed craft stay fixed to the ground point as now, and landed starts in scenarios sit on the terrain height.
- Ground can lie below the reference radius. Code that treats negative altitude as underground must change.
- Legs, sliding and tipping are stage 4. Until then a slope steeper than a limit **(proposed: 15°)** counts as a failed landing, and on gentler ones the craft settles to match the slope **(proposed)** so it does not float or sink on one side.

## Instruments

Each reading says what its height is measured from.

| Reading | Source | Limits |
|---|---|---|
| **Navigation altitude** | Tracking: distance from the body's centre minus its reference radius | Says nothing about hills |
| **Barometric altitude** | Air pressure at the craft, through a standard curve for that body | Only in air; height above the reference level, not the ground |
| **Vertical speed** | Rate of climb or descent, signed | Shown beside velocity on a suborbital path (user's request) |
| **Height over ground** | Straight down to the ground below the craft | Shown below 15 km. No beam, tilt or dropout is modelled (user's decision). |

The HUD names the source it is showing, switching to height over ground below 15 km. The simulation itself may use true height for rules such as warp limits and crash checks, but never shows it as an instrument.

## When things go wrong

- Server error or lost worker: keep drawing what is held, show a short message, restart the worker and resend the interests.
- Missing or bad base map: that body uses its generated base, with a console error.
- WebGL fallback: terrain works the same, since generation is on the CPU.

## Performance targets

Measured on an Apple M2 at the user's normal window size, with today's numbers recorded first.

- No frame-rate drop against today in orbit, on descent or on the ground.
- Terrain work on the main thread under 1 ms in a typical frame and 3 ms in the worst.
- From an empty cache, full detail at the craft within 1 s.
- On a direct 2.5 km/s impact course at the Moon, finest contact ground present at least 5 s before contact.

## Stages

Each is playable and gets its own implementation plan.

1. **Moon ground.** Server and boundary, Moon map layers with generated craters, matching colour map, tile drawing with blending, slope lighting, contact, navigation altitude and height over ground, and look-ahead for both contact and view. Also turn the Moon's spin the right way: every orbit in the game runs about −Y while every planet spins about +Y, so a real map would not keep the near side facing Earth. Stage 1 turns the Moon over (axial tilt 178.46°).
2. **Materials and Earth.** Material table, water glint, Earth elevation and coastline, flattened launch site, barometric altimeter, haze distance. Earth's spin already matches its orbit (axial tilt 156.56°). The scenarios' `rotationPhase` for Earth keeps the launch pad on land in today's map; set it again for the real one.
3. **Detail and regions.** Sharper region maps, including the Moon's poles, close-up ground shading, hill shadows, remaining bodies.
4. **Landing for real.** Legs, footpads, sliding, tipping.
5. **Biomes.** Plants and rocks. Needs its own design.

## Testing

- Ground function: same input gives the same height; asking for finer detail changes height by no more than the stated error; no steps across tile or cube-face edges.
- Map layers: no step at the edge of a region, at a cube-face edge or at a pole.
- `maxHeight` is never exceeded by sampling finer levels.
- Contact: the height physics uses equals the drawn triangle's height at the same point, under rotation.
- Fast approach: a scripted impact finds the ground at every speed up to 12 km/s and never tunnels.
- Boundary: the whole flow passes over the delayed, serialising transport, including out-of-order and stale replies.
- Browser: scripted orbit, descent and landing with frame times recorded and screenshots checked for cracks and popping.

## Left to the builder

Tile resolution, maximum level per body, noise and crater formulas, map file format, exact names, and how much work each worker does per turn.

