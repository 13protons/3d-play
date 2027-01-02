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

1. Press **PLAN MOON TRANSFER**. It finds the next point on your orbit where a burn reaches the Moon, and sets up a pass about 300 km above it.
2. To change the plan, press **Adjust** and watch the Moon pass in the panel. You can also click your orbit line in the orbital view to place or move the burn yourself.
3. Press **Warp**, turn on the maneuver hold, and go to full throttle when "Burn in" reaches zero. The engine cuts itself off when the planned ΔV has been delivered.
4. On the way, **MOON PASS** at the top shows how close you will get. In the orbital view your path turns blue where the Moon's gravity takes over, and carries on into the orbit it would throw you into. MEET marks where the Moon will be by then. A small correction burn makes a big difference: a tiny error leaving Earth is thousands of kilometres at the Moon.
5. Once you are close, the view shows the pass in detail: the edge of the Moon's pull, your closest point (PE) and where you would leave (OUT). Press **PLAN MOON ORBIT** and fly that burn the same way. Without it you swing past and leave. Once in orbit, burn retrograde to come down.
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

- `src/sim/`: physics, run in web workers: planets, vehicle, terrain, and one that measures the air on a craft. No rendering code.
- `src/state/`: Zustand stores, and `bridge.ts`, which owns the clock and drives the workers.
- `src/render/`, `src/ui/`: the 3D scene and the HUD.
- `src/audio/`: sound effects and music. `scripts/audio/` makes the files they play.
- `public/data/`: scenarios and bodies as JSON.
- [`.claude/skills/self-review`](.claude/skills/self-review/SKILL.md): the seven reviews a branch gets before it merges.
- [`src/parts/README.md`](src/parts/README.md): making rocket parts.
- [`notes/00-overview.md`](notes/00-overview.md): architecture; [`notes/playable-roadmap.md`](notes/playable-roadmap.md): what's next.
