# The rAF Architecture (as built — Phase 12, "the bare loop")

How BugScope schedules frames after the Phase 12 unification: input handlers record and wake, the
tick does all the work, ONE render per frame, owned by us. This document describes the code as it
IS; the mechanics live in `src/components/SigmaGraphView.tsx` (the frame, the wake sources, the
scheduler redirect) and `src/lib/frameInbox.ts` (the input↔frame seam).

It replaces two earlier recon documents (`raf-unification-plan.md`, `raf-unification-final-plan.md`,
preserved in git history at `9c496ab`). Their four-loop inventory was right; two of their central
claims were not — see "Corrected facts" below — and their strategy of editing the sigma fork under
`.deps/` is forbidden (`.deps/` is regenerated build output; edits evaporate).

## The loops: before and after

Before Phase 12, four independent `requestAnimationFrame` chains interleaved:

1. **Our frame loop** (`src/lib/rafLoop.ts`, one callback slot per mounted `SigmaGraphView`) —
   layout tick, position writes, transitions, bbox easing, repaint, label pass.
2. **Sigma's `renderFrame`** — `scheduleRender()` debounces a `render()` to the next rAF; fired by
   sigma's own camera `updated` handler, window resize, `setSetting`/`setSettings`,
   `setCustomBBox`, and any `refresh({ schedule: true })`.
3. **A parked-label one-shot** — a second `rafLoop` slot (`labelRafKey`) that camera moves and
   resizes scheduled while our loop was parked, running a label-only pass + conditional repaint.
4. **`Camera.animate()`'s own rAF chain** — the 250ms wheel-zoom easing.

Plus a fifth, minor one: sigma's `renderHighlightedNodesFrame` (hover highlights).

After Phase 12, loops 2 and 3 are gone. What remains, by design:

- **Our frame loop** — the ONLY loop that renders. One `renderer.refresh()` per frame, from step 6
  of the frame (below). It parks itself when nothing is moving; a parked idle view runs **zero**
  rAF callbacks (`rafLoop` cancels its own frame when the last callback leaves).
- **`Camera.animate()`'s rAF chain** — deliberately untouched. It is math + `setState()` +
  `updated` emission only; it renders nothing. Its `updated` events post to the camera inbox and
  wake our loop, so during a wheel zoom the render cadence is still ours: one per frame.
- **`renderHighlightedNodesFrame`** (guarded at sigma.ts:1239) — deliberately untouched. It
  repaints hover highlights only; one frame of redundancy on wakeup is accepted.

## The scheduler redirect (zero `.deps` edits)

Immediately after `new Sigma(...)`, the construction effect overrides the INSTANCE's scheduler:

```ts
renderer.scheduleRender = (() => {
  wakeLoopRef.current()
  return renderer
}) as typeof renderer.scheduleRender
```

- **Instance, not fork.** `.deps/` is regenerated build output — an edit there evaporates on the
  next rebuild. The instance patch is visible, greppable, and survives.
- **Redirect, not no-op.** Every internal `scheduleRender`/`scheduleRefresh` caller is *owed a
  render*: `scheduleRefresh()` is `refresh({ ...opts, schedule: true })`, which has already set
  `needToProcess` by the time it reaches `scheduleRender()`. A pure no-op would silently break
  every such caller (its render would simply never happen). The redirect keeps the promise while
  moving the render into the frame's single `repaint()` — the woken frame's synchronous
  `refresh()` honours the `needToProcess` state those callers left behind.
- Internal callers now funnelled into our loop: sigma's own camera `updated` handler (sigma.ts
  ~:359), window resize (~:405), `setSetting`/`setSettings` (~:1939/:1970), `setCustomBBox`
  (:2343), and any `refresh({ schedule: true })` site.
- No pre-patch stray frame exists: the Sigma constructor ends in a *synchronous* `refresh()`.

## The inbox pattern (`src/lib/frameInbox.ts`)

Input handlers fire inside wheel/mousemove dispatch — the worst place to do work. The flame-chart
offender this phase removed: the camera `updated` handler computed band progress, called App's
zoom publisher (`useZoomGranularity`), and could trigger a React re-render that *builds a graph* —
all synchronously inside wheel dispatch.

Now every hot handler is **record-and-wake**: it posts its reading to a latest-reading mailbox
(`createFrameInbox<T>()`: `post` overwrites, `take` consumes, `isEmpty` for the parking predicate)
and wakes the loop. The frame consumes each inbox at most once per tick:

- **Camera inbox** (`{ ratio, animating }`). The handler's body is the post + wake — O(1), ~15
  events per wheel gesture. The frame writes the band's `targetP` (a pure function of the ratio
  over the band geometry) FIRST, then calls the publisher at most once per frame. `animating` is
  captured at event time because the reading outlives the event: the publisher's resting-only
  band demotion must judge the flag the reading was taken under (the final `updated` of any
  camera animation arrives with `isAnimated()` false — the one reading allowed to demote).
- **Drag inbox** (`{ x, y }` viewport pointer). `moveBody` keeps only what must be synchronous —
  the gate checks and `preventSigmaDefault()`/`preventDefault()`/`stopPropagation()` (the captor
  reads the flag right after the handler returns) — then posts + wakes. The frame applies the
  frozen-bbox mapping (`src/lib/dragMapping.ts`) and the kernel pin once per frame from the
  latest pointer; the pin is idempotent on position, so kernel semantics are unchanged. `endDrag`
  flushes the inbox at event time so a release never loses its final move or the moved flag, and
  only a pin that LANDS marks the gesture as moved (a rejected ghost/disc pin must not swallow
  the trailing click).
- **Hover** (`enterEdge`/`leaveEdge`) needs no payload: set the hovered ref + wake. The frame's
  repaint draws the highlight ≤1 frame later.
- The captor `wheel` fit-disarm stays in-event: one boolean write.

## The frame (`frame()` in SigmaGraphView.tsx)

```
1. consume inboxes   (camera → band targetP + zoom publisher; drag → mapping + pin)
2. layout.tick()
3. positions → attrs (writePositions | applyBandFrame + applyBandEdgeFrame)
4. stepTransition    (ghosts + scalar channels)
5. bbox aim/ease     (+ the pending fit, fired alongside the final ease)
6. repaint()         — the ONE renderer.refresh(); synchronous, cancels nothing because
                       nothing else schedules
7. runLabelPass()    — must read post-repaint state (the torn-transform fix): between
                       setCustomBBox and the next render, sigma's getGraphDimensions() and
                       normalizationFunction disagree
8. park when atRest && no transition && no bbox ease && bandClean && inboxes empty
```

The one sanctioned second repaint: on the parking frame, if the label pass changed the label set,
it is repainted before the park — a parked view's labels must be painted, not left for a next
frame that will never come. The inbox-emptiness veto is evaluated at the park decision itself
(after the repaint), because sigma can emit events synchronously from inside a render while
`loopRunningRef` is still true — that poster's `wakeLoop()` was a no-op, and the veto is what
keeps its reading from being stranded by the park.

## Wake sources (`wakeLoop`, the only wake mechanism)

- The **scheduler redirect** — every internal sigma `scheduleRender`/`scheduleRefresh` caller.
- The **camera inbox** post (pan, zoom, the fit animation's ticks).
- The renderer's **`resize`** event (labels re-rank against the new viewport).
- **Hover** (`enterEdge`/`leaveEdge`).
- The **drag inbox** post (`moveBody`), and `endDrag`'s cool-down after a released drag.
- The **seed effect** (mount and every graph swap) and the **layoutParams reheat** effect.
- The **style effect** (label competition re-run after a prop repaint).

A wake while the loop runs is a no-op; a parked view wakes, runs one full frame (tick no-ops when
settled), and re-parks.

## Corrected facts (what the recon docs got wrong)

Both verified against `.deps/sigma.js/packages/sigma/src/sigma.ts`:

1. **`refresh(opts)` is either/or** (sigma.ts:2121): `if (schedule) this.scheduleRender(); else
   this.render();`. A plain `refresh()` renders synchronously and schedules NOTHING. The recon
   docs' headline claim — "our frame double-renders because refresh() also schedules" — is false.
2. **`render()` self-cancels** (sigma.ts:1264-1267): it cancels any pending scheduled render
   before drawing, so even a scheduled frame racing a synchronous render could not double-paint.

The real per-frame waste before Phase 12 was therefore not a systematic double paint but the
*extra* renders around ours — sigma's deferred camera/resize/settings renders racing our loop, the
hover `refresh({ schedule: true })` renders, and the parked-label one-shot — plus the event-time
work in the camera handler. All of those are now either redirected into, or performed by, the one
frame.
