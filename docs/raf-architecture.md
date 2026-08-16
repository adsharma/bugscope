# The rAF Architecture (as built — Phase 12 "the bare loop" + Phase 12b "one client")

How BugScope schedules frames: input handlers record and wake, one tick does all the work, ONE
render per frame — and, since Phase 12b, **literally one `requestAnimationFrame` callback in the
entire application**. The mechanics live in `src/lib/rafLoop.ts` (the store and its single loop),
`src/components/SigmaGraphView.tsx` (the frame, the wake sources, the three instance patches) and
`src/lib/frameInbox.ts` (the input↔frame seam).

It replaces two earlier recon documents (`raf-unification-plan.md`,
`raf-unification-final-plan.md`, preserved in git history at `9c496ab`); their strategy of editing
the sigma fork under `.deps/` is forbidden (`.deps/` is regenerated build output; edits evaporate).

## Why one client (the design's rationale)

There is a hidden tax in the browser for multiple rAF callbacks, even when they do nothing. Each
callback is a separate scheduler client; on Apple hardware, Safari's rAF is a CADisplayLink client
co-paced with the compositor in silicon, and every extra client contributes **phase noise** —
sub-frame microjitter that frame-granularity profilers cannot see, because every frame still
"hits" its slot. This is the product of the author's ~15 years of chasing sub-frame microjitters:
a single loop gives the compositor one clean client to pace, and a modest phone can then render
essentially anything ("my iPhone 12 mini can render anything if you give it a single loop"). The
pattern that has served: a **rAF singleton store** — registration of animations, add/remove/active,
one rAF iterating the registered callbacks each tick, and a framerate getter smoothed across ~5
frames. `src/lib/rafLoop.ts` is that store.

The corollary is the **timer rule**: no scheduler clients in the render path but the singleton. A
`setTimeout` wake is another scheduler client, so render-path deferrals ride the loop (zero-
duration one-shots); only genuine UI-level timers survive (the QueryBox 3s typing debounce).

## The store (`src/lib/rafLoop.ts`)

One `Map<string, callback>`, one rAF, lazy in both directions: self-starts on the first `add`,
self-stops (cancelling its frame) when the last registration leaves. A parked app is **zero**
scheduler clients — no rAF, no timers.

- `add(fn, { id })` / `remove(id)` — replace-on-re-add; callbacks receive `(dt, now)` measured by
  the loop itself (dt 0 on the first tick of a running span; a parked gap is never handed out).
- `active()` / `size` / `running` — introspection; `active()` lists registered ids in insertion
  order, animations included.
- `fps()` — observed frame rate smoothed over the last 5 measured deltas (`N·1000 / Σdeltas`).
  Measured, never assumed: a ProMotion display reads ~120. While parked it reports the last
  measured window; read `running` to interpret it.
- `animate(onTick, { duration, easing?, id? })` — the timed-animation primitive: fire-and-forget,
  awaitable (`done` resolves `'completed' | 'cancelled'`, never rejects), cancellable by handle or
  `cancel(id)`. `onTick` receives eased t ∈ [0,1]; the final tick fires with t exactly 1, once,
  and `done` resolves after it. Starting a new animation under a live id cancels/replaces the old
  one (the fork's camera-animate semantics, promoted to a store rule). Zero duration = one tick at
  t=1 on the next frame.
- `tweenTo(ref, target, opts)` — the object tween: in-place interpolation of a live object's
  nested numeric leaves toward a partial target, compiled once per start into flat arrays and
  applied with zero allocations per tick, exact target values verbatim on the final tick, and
  ping/pong continuity via same-id replacement (`from` is captured from the object's current,
  possibly mid-flight values). Every rule is documented in `src/lib/objectTween.ts`'s header.
- `createRafLoop(scheduler?)` — the injected-scheduler seam node tests drive manually; the shared
  `raf` export is the app's singleton.
- `useRAF(id, fn, enabled?)` (`src/hooks/useRAF.ts`) — lifecycle-bound registration for React
  consumers: latest-fn ref (re-renders never re-register), StrictMode-safe. SigmaGraphView
  deliberately does not use it — its frame parks itself by leaving the store.

## The loops: before and after

Before Phase 12, four independent rAF chains interleaved (our loop, sigma's `renderFrame`, a
parked-label one-shot, `Camera.animate()`'s chain) plus sigma's `renderHighlightedNodesFrame`.
Phase 12 killed the middle two and left two survivors alive by design. Phase 12b absorbed the
survivors:

- **`Camera.animate()`'s rAF chain** → the **camera tween redirect**: an instance patch drives
  the same interpolation (extracted to `src/lib/cameraTween.ts`, fork-parity easings and
  defaults) from a `raf.animate` registration under `${rafKey}:camtween`. A wheel zoom's 250ms
  easing now ticks inside our loop.
- **`renderHighlightedNodesFrame`** → the **highlight redirect**: `scheduleHighlightedNodesRender`
  is instance-patched to a dirty flag + wake; the frame covers the flag with its ordinary repaint,
  or — when the flag is the tick's only dirty work — runs sigma's own lightweight hover pass
  (`renderHighlightedNodes` + `renderEdgeLabels`, both private-but-runtime-reachable) instead of a
  full refresh.
- The drag machine's `setTimeout(0)` click-flag clear → a zero-duration `raf.animate` one-shot
  (`${rafKey}:clearmoved`). The trailing `click` is dispatched in the same input-task sequence as
  its mouseup, before any rendering opportunity, so the next loop tick still outlives it.

End state: `grep -rn "requestAnimationFrame" src/` finds exactly one call site — the store's own
`tick` (plus its default-scheduler wrapper) in `rafLoop.ts`. Sigma's remaining internal timers are
`.deps` event-time artifacts (the captor's double-click window and its post-mouseup
`draggedEvents` reset), not per-frame clients; a parked idle view runs zero rAF callbacks and zero
timers.

## The three instance patches (zero `.deps` edits)

All three are patched on THE INSTANCE in SigmaGraphView's construction effect — `.deps/` is
regenerated build output, and an instance patch is visible, greppable, and survives a rebuild.

1. **The scheduler redirect** (`renderer.scheduleRender`): every internal deferred-render caller
   (sigma's camera `updated` handler ~:359, window resize ~:405, `setSetting`/`setSettings`,
   `setCustomBBox` :2343, any `refresh({ schedule: true })`) is *owed a render*; the redirect
   records the debt (`renderOwedRef`) and wakes the loop, and the frame's repaint pays it. A pure
   no-op would silently break those callers; the debt flag is what keeps the cheap highlights
   path from ever standing in for a promised full render.
2. **The camera tween redirect** (`camera.animate` + `camera.isAnimated`). Coverage is total
   because the captors look `animate` up at call time (mouse.ts:162/:205/:348,
   touch.ts:145/:182 — no bind-time capture) and `animatedZoom`/`animatedUnzoom`/`animatedReset`
   all route through `this.animate` (camera.ts:245-286). Fork parity: same durations and easings
   (named per call site; defaults `quadraticInOut`/150ms ported in `cameraTween.ts`), exact
   target state on the final tick, a replacing animate invokes the superseded callback
   (camera.ts:230-238), partial-target merge via `validateState`.

   **The load-bearing invariant**: the zoom publisher's band demotion (`resolveZoomView`) acts
   only on a reading taken with `isAnimated() === false`, relying on the final `updated` of any
   camera animation arriving at rest. The fork guaranteed this by nulling `nextFrame` BEFORE the
   final `setState` (camera.ts:202-204; `isAnimated()` is `!!this.nextFrame`, :137-139). The
   patch replicates it: the tween's live flag is cleared, THEN the final `setState` emits, THEN
   the completion callback runs — and `isAnimated` is patched to read that flag, because the
   original's `nextFrame` stays null forever under the patch (unpatched, no reading would ever
   look animated and every band would work; but a reading taken DURING a tween must look
   animated, or a mid-flight zoom could demote a band it is still crossing).
3. **The highlight redirect** (`scheduleHighlightedNodesRender`, private → runtime method): set
   `highlightsDirtyRef`, wake. Callers: hover enter/leave-node transitions (sigma.ts :428/:439)
   and stage-leave (:480/:485). The fork's own guard (:1239 — suppressed under a pending full
   render) is subsumed: flag + wake is idempotent and a full repaint clears the debt anyway
   (render() ends by rendering highlighted nodes, :1335-1336).

## The inbox pattern (`src/lib/frameInbox.ts`)

Unchanged from Phase 12. Hot input handlers (camera `updated`, drag `moveBody`) are
record-and-wake: post the latest reading to a one-slot mailbox, wake the loop; the frame consumes
each inbox at most once per tick. The camera reading carries `{ ratio, animating }` captured at
event time — `animating` now answered by the patched `isAnimated()` — because the reading outlives
the event and the demotion gate must judge the flag it was taken under. During a camera tween the
emissions arrive from our own loop tick rather than a fork rAF, but the seam is identical: the
tween registration ticks, `setState` emits, the handler posts, the (already running) loop's next
frame consumes.

## The frame (`frame()` in SigmaGraphView.tsx)

```
0. consume the highlight flag (set by the highlight redirect)
1. consume inboxes   (camera → band targetP + zoom publisher; drag → mapping + pin)
2. layout.tick()
3. positions → attrs (writePositions | applyBandFrame + applyBandEdgeFrame)
4. stepTransition    (ghosts + scalar channels)
5. bbox aim/ease     (+ the pending fit, fired alongside the final ease)
6. THE RENDER DECISION:
     highlights-only tick (flag set; settled; no readings; no fit; no owed render)
       → renderHighlightsOnly()          — sigma's lightweight hover pass
     otherwise
       → repaint()                       — the ONE renderer.refresh() of the frame
7. runLabelPass()    — post-render state (the torn-transform fix); runs on both paths
8. park when settled && inboxes empty && flag clear && no owed render
```

The frame receives `(dt)` from the loop (it no longer measures its own). The one sanctioned second
repaint survives: on the parking frame, a changed label set is repainted before the park. The park
veto now covers four late arrivals — either inbox, a highlight flag set during the render, and a
render debt recorded during it.

## Wake sources (`wakeLoop`, the only wake mechanism)

- The **scheduler redirect** — every internal sigma `scheduleRender`/`scheduleRefresh` caller
  (these also record the render debt).
- The **camera inbox** post (pan, zoom, every camera-tween tick — the tween itself rides the loop
  as a registration, so its emissions originate inside our own tick).
- The **highlight redirect** (hover enter/leave-node, stage-leave).
- The renderer's **`resize`** event (labels re-rank against the new viewport).
- **Hover** (`enterEdge`/`leaveEdge`).
- The **drag inbox** post (`moveBody`), and `endDrag`'s cool-down after a released drag.
- The **seed effect** (mount and every graph swap) and the **layoutParams reheat** effect.
- The **style effect** (label competition re-run after a prop repaint).

Not wake sources but registrations of their own, under this mount's reserved ids: the camera
tween (`:camtween`) and the click-flag one-shot (`:clearmoved`) — both cancelled in the
construction effect's teardown.

## Corrected facts (verified against `.deps/sigma.js/packages/sigma/src/sigma.ts`)

1. **`refresh(opts)` is either/or** (sigma.ts:2121): a plain `refresh()` renders synchronously
   and schedules NOTHING.
2. **`render()` self-cancels** (sigma.ts:1264-1267): a scheduled frame racing a synchronous
   render could never double-paint.

## Flame-chart expectations (what a profile of the built app should show)

- **One rAF callback per frame, total** — the store's `tick`, whatever is animating.
- **Wheel zoom**: the camera tween's easing and `setState` appear INSIDE our tick (a
  `:camtween` registration running alongside the frame); each emitted reading is consumed by the
  frame's inbox pass on the following tick — the same ≤1-frame seam two sibling rAF callbacks
  had, now inside a single client. No sigma-owned rAF anywhere.
- **Hover on a parked graph**: one flag write + wake at event time; one loop tick running the
  lightweight highlight pass; re-park. No reducer sweep, no full refresh.
- **Parked idle**: zero rAF callbacks, zero timers.
