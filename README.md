# Solar

A Kerbal-style space sim in the browser, at real scale and with real n-body gravity. Built with React, TypeScript, React Three Fiber and three.js (WebGPU).

## Run it

```bash
npm install
npm run dev
```

Use a browser with WebGPU. The main menu lists the scenarios; start with **Mission: Land on the Moon**.

## Fly to the Moon

You start in a 250 km Earth orbit with about 8,000 m/s of ΔV. The trip needs roughly 3,100 to leave, 700–900 to enter lunar orbit and 2,000–3,000 to land.

1. In the orbital view, click your orbit line to place a maneuver node.
2. Add prograde ΔV (about 3,120 m/s), then click elsewhere on the orbit to move the node (it keeps its ΔV) until the panel says the Moon pass is low but not an impact.
3. Press **WARP TO BURN**, turn on the maneuver hold, and go to full throttle when "start in" reaches zero. The engine cuts itself off when the planned ΔV has been delivered.
4. A small correction burn on the way makes a big difference: a tiny error leaving Earth is thousands of kilometres at the Moon.
5. Near the Moon the craft switches to the Moon's frame by itself. Burn retrograde at the closest point to enter orbit, then again to come down.
6. Touch down slowly and without sideways drift. Any crash fails the mission.

## Controls

| Key | Action |
|---|---|
| `W` `S` / `A` `D` / `Q` `E` | Pitch / yaw / roll |
| `Z` / `X` (hold) | Throttle up / down |
| `Ctrl+Z` / `Ctrl+X` | Full throttle / cut |
| `Space` | Next stage |
| `T` | Stop rotating |
| `[` / `]` | Slower / faster time |
| `M` | Orbital / vehicle view |
| `Esc` / `?` | Pause / shortcut list |

Steering and engines work only at 1× time.

## Develop

```bash
npm run check   # types, lint, tests
npm run build
```

- `src/sim/`: physics, run in two web workers (planets, vehicle). No rendering code.
- `src/state/`: Zustand stores, and `bridge.ts`, which owns the clock and drives both workers.
- `src/render/`, `src/ui/`: the 3D scene and the HUD.
- `public/data/`: scenarios and bodies as JSON.
- [`src/parts/README.md`](src/parts/README.md): making rocket parts.
- [`notes/00-overview.md`](notes/00-overview.md): architecture; [`notes/playable-roadmap.md`](notes/playable-roadmap.md): what's next.
