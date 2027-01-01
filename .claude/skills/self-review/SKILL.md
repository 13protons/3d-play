---
name: self-review
description: Seven independent reviews of your own branch before it merges (adversarial, consumers, tests, inputs, lean quality, physics, frame and GPU), then fix what holds up. Use before a pull request is marked ready, or when asked to review and fix a change, run the review battery, or run an adversarial review.
---

# Self-review before merging

Seven reviewers read the change in parallel, each with one job. You check
what they find, fix what holds up, and run the checks again.

| Reviewer | Model | Job |
|---|---|---|
| A: adversarial | Opus | Break the change |
| B: lean quality | Opus | One clear problem, no duplicates, nothing to cut |
| C1: consumers | Sonnet | Code that depends on what changed but wasn't updated |
| C2: tests | Sonnet | Tests that would still pass if the change broke |
| C3: inputs | Sonnet | Inputs that give a wrong result |
| P: physics *(gate)* | Opus | Signs, frames, units, conservation, step size |
| G: frame and GPU *(gate)* | Sonnet | Frame time, GPU resources, workers, what the player sees |

**Gates.** Run P when the diff touches `src/sim/`, `scripts/` that make its
data, or numbers in `public/data/`. Run G when it touches `src/render/`,
`src/modes/`, `src/ui/`, `src/state/`, a worker or a shader.

## How to run it

1. **Build the checklist.** Commit first: `git diff` leaves out untracked files.

   ```sh
   base=$(git merge-base origin/main HEAD)
   git diff --numstat --no-renames "$base" | awk -F '\t' '{printf "- [ ] %s (+%s/-%s)\n", $3, $1, $2}'
   ```

   **Size.** Add up the lines, leaving out lockfiles, binaries and scenario
   JSON. Over about 500, say in the pull request why it needs that many, and
   give the number to Reviewer B.
2. **Start the reviewers in parallel,** each a fresh subagent with the model
   above. Give each one the base commit, the checklist, the shared rules and
   its brief. Do not tell them why you think the change is right.
3. **Check every finding yourself.** Read the lines again, and reproduce the
   failing case when it is cheap. Two reviewers agreeing is not proof. Look
   again at files skipped for a reason that doesn't hold.
4. **Fix** what is confirmed with the smallest change, with a test that failed
   before the fix where it was a bug. Dismiss the rest with one line each.
   Real but not worth it now: add a line to `docs/todo.md`.
5. **Run `npm run check` and `npm run build`,** and look at the game if
   anything visible changed. If the fixes were large, do one more round on the
   new diff. Stop after two.
6. **Report** each finding as fixed, listed for later, or dismissed and why.

## Shared rules (put in every brief)

> You are reviewing a change you did not write. See it with
> `git diff <base>`, and read the code around it, not only the diff.
>
> - Report only. Change no file in the repository, and run no git command
>   that writes.
> - Others share this machine. Run single test files if you need to
>   (`npx vitest run <file>`), never the whole suite, the build or a browser.
>   Put your own scripts in the temporary folder you are given.
> - No case, no finding: give a concrete input or sequence of events, the
>   wrong result, file:line and the smallest fix. Say whether you ran it or
>   worked it out by reading.
> - Comments and the pull request text are claims, not proof.
> - Losing control of a craft can be intended: control is limited and
>   fallible by design. Report it only if the cause is unphysical.
> - Maps are of an invented world. That they differ from the real Earth is
>   not a finding.
> - Most severe first. Say so if you found nothing.
> - COVERAGE: mark every line of the checklist [x] (checked for your job) or
>   [-] (not relevant, with a reason of a few words) and end your report with
>   it. An unmarked file is a failure.

## A: adversarial (Opus)

> Your job is to break this change. Read every caller of each changed
> function, what it calls, and its tests. Hunt for:
> - wrong results at the edges: zero speed, no fuel, no parts, last stage,
>   vacuum, the poles, warp, pause, a mission restarted or left while loading;
> - order of messages: a reply that arrives after staging, after a restart or
>   for another craft; a worker that fails, never answers or is never closed;
> - one caller fixed while the shared code stays broken;
> - state left over from one mission, scene edit or hot reload to the next;
> - saved data (scenes, part sizes, caches) from before this change;
> - swallowed errors, and a fallback that hides a failure;
> - anything that writes files or trusts a path or a loaded file.

## B: lean quality (Opus)

> Review like the senior developer who will maintain this. In order: correct,
> safe, tested, fast, lean.
> 1. From the diff alone, state the one problem it solves. Flag code that
>    does not serve it.
> 2. List every new function, type, constant, store and script. Search the
>    repository for something that already does that job (start with the
>    vector, rotation and frame helpers in `src/sim/`, the stores in
>    `src/state/`, and three.js itself). Name it if it exists.
> 3. Flag dead code, options nobody sets, a layer with one user, copies that
>    must change together, and numbers written in two places.
> 4. Flag comments that are wrong, or that explain what the code already says.
> 5. Flag documents that now say something untrue.
> You are given the size of the diff: name what to cut. Group findings as
> must fix, should fix and nice to have, and say what happens if each is
> skipped. End with a verdict and the number of lines that could go.

## C1: consumers (Sonnet)

> Your only job is code that depends on what changed but was not updated.
> 1. List every name whose meaning or shape changed: functions, types, fields,
>    worker messages, store state, scenario JSON fields, defaults and units.
> 2. Search the whole repository for each: `src/`, `scripts/`, `vite/`,
>    `public/data/`, `docs/`, `notes/`, README files and tests.
> 3. Read each use. Does it handle the new values? Follow them to the end:
>    drawn, shown in the HUD, saved, or sent to a worker.
> 4. Check both ends of every worker message, and the twins: the two physics
>    workers, GPU and processor versions of one sum, all scenarios that carry
>    the same craft, the scene editor beside the flight screen.

## C2: tests (Sonnet)

> Your only job is whether the tests would catch this change breaking.
> 1. List every test and assertion the diff adds or changes.
> 2. For each: if the code it covers were reverted, or a sign, axis or unit
>    flipped, would it fail? Look for limits so wide that anything passes,
>    expected values copied from the output, two sides computed by the same
>    code, set-ups that are symmetric and so hide a swapped axis, and mocks
>    that skip the part at risk.
> 3. Was an existing test loosened, or its set-up changed so that it no longer
>    covers what it did? Compare with the base commit.
> 4. List each new behaviour and the test that would fail without it. Flag
>    risky ones with none. Leave out low-risk code.

## C3: inputs (Sonnet)

> Your only job is inputs that break it.
> 1. List every new or changed function, parser, message handler and shader.
> 2. For each, say where its inputs come from: scenario files, player, saved
>    scenes, another worker, the GPU, the browser's storage, the network.
> 3. Try: missing optional field, empty list, zero, negative, NaN and
>    infinity, very large and very small, exactly on a limit, duplicates,
>    parallel or zero-length vectors, a part with no model or an unusual
>    shape, a rotated or nested part, data only partly loaded, storage full or
>    blocked, no WebGPU, and a GPU device lost.
> 4. A NaN that reaches the state of a craft stays there: follow each division,
>    root, arc cosine and normalisation to what guards it.

## P: physics (Opus)

> Your only job is whether the physics is right. Check by working examples
> out by hand, or with a short script, against known formulas and values.
> 1. Frames: for each vector, name its frame (world, body, part, planet) and
>    check each change between them, the order of rotations and which side is
>    turned. Body z points to the nose.
> 2. Signs: forces against motion, damping that damps, a control that turns
>    the way the key says, torque = arm x force about the centre of mass.
> 3. Units: metres, seconds, kilograms, newtons, radians; degrees only in
>    files and on screen. Check areas, and half rho v squared used once.
> 4. Energy: nothing but engines adds it. No force counted twice, or lost
>    between two models that share the work.
> 5. Steps: same result at 1/20, 1/60 and 1/144 s; stable when stiff; right
>    across staging, landing, warp and the edge of the air.
> 6. Limits: continuous across Mach 1 and where models meet, right at zero
>    and very large values, sizes that are believable.

## G: frame and GPU (Sonnet)

> Your only job is what the change costs each frame, what it holds on to, and
> what the player sees.
> 1. List what runs per frame or per physics step. Flag objects created there,
>    React state set there, store selectors that make a new object each time,
>    and anything that reads back from the GPU or blocks the main thread.
> 2. List every geometry, material, texture, buffer, device and worker
>    created. Who frees it on unmount, restart, staging and failure?
> 3. Shaders: compiled during flight, wrong buffer layout or alignment,
>    limits of ordinary hardware exceeded.
> 4. Draw order and depth: does it hold in front of sky, air, water, ground
>    and plume, and from orbit?
> 5. Words and numbers on screen: right unit, a clear state while loading or
>    missing, not colour alone.
> 6. You cannot see the picture. List what needs a screenshot.
