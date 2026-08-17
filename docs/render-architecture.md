# The Render Architecture (as built — post-sigma-ectomy)

How BugScope draws and schedules: input handlers record and wake, one tick does all the work, ONE
synchronous paint per frame — and **literally one `requestAnimationFrame` callback in the entire
application**. As of the sigma-ectomy (phases E1–E6) the renderer underneath that loop is **ours**:
no sigma dependency, no `.deps/` fork, no instance patches. The mechanics live in:

| Concern | Module |
|---|---|
| The scheduler — the one rAF store | `src/lib/rafLoop.ts` |
| The frame, the wake sources, the composition | `src/components/GraphView.tsx` |
| The renderer façade — layers, GL, resize/DPR | `src/render/renderer.ts` |
| The one coordinate authority | `src/render/viewTransform.ts` |
| Every pinned feel constant (THE feel seam) | `src/render/settings.ts` |
| Display fill (zero-alloc typed-array writes) | `src/render/displayPipeline.ts` |
| The one styling authority | `src/render/styleResolver.ts` |
| The 2D overlay passes (labels, edge labels, hover) | `src/render/overlay.ts` |
| Camera state machine + clamps | `src/render/camera.ts` |
| Gesture capture (mouse + touch) | `src/input/{mouseCaptor,touchCaptor,captorUtils}.ts` |
| Event dispatch + the hover machine | `src/input/interactionDispatcher.ts` |
| Hit testing | `src/lib/cpuPicking.ts` + `src/input/pickCache.ts` |
| The input↔frame seam | `src/lib/frameInbox.ts` |
| The graph container | `src/graph/graphStore.ts` |

## Final architecture

```
INPUT (event time, O(1))                          FRAME (the one work site)
  input/mouseCaptor ─┐                              0. pick generation bump
  input/touchCaptor ─┼─ input/interactionDispatcher 1. inboxes (camera → targetP+publisher; drag → pin)
   (fork captor port) │   {click,down,up,move,      2. layout.tick()            (sage kernel)
                      │    enter,leave}×{Node,      3. positions → attrs        (writePositions | bandFrame)
  render/camera ◄─────┘    Edge,Stage}              4. stepTransition           (ghosts)
   (state+clamps;          │                        5. bbox ease → renderer.setViewFrame(bbox)
    animate ⇒ raf.animate) ▼                        6. renderer.render()  ── ONE synchronous paint
      │'updated'→ cameraInbox → wakeLoop               displayPipeline.fillFrame (StyleResolver)
  input/pickCache ◄── cpuPicking + raf.before          gl-edges (body+head) → canvas-edgeLabels
                                                       → gl-nodes (discs) → canvas-overlay (labels+hover)
  render/viewTransform — THE coordinate authority   7. runLabelPass (FlexSet over viewportAffine)
  graph/graphStore — attrs retained BY REFERENCE    8. park when settled & inboxes empty
   (CSR order = paint order = pick order)          SCHEDULER: lib/rafLoop — the ONE rAF client
```

**Module rule**: `input/*` + `render/*` depend on viewTransform + settings + rafLoop and nothing
React; `GraphView` is the only composition site.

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

The corollary is **the timer rule**: no scheduler clients in the render path but the singleton. A
`setTimeout` wake is another scheduler client, so render-path deferrals ride the loop (zero-
duration one-shots). Exactly three classes of timer survive, each deliberately:

1. **Input-path captor timers** — the double-click window (`doubleClickTimeout`) and the
   post-mouseup `draggedEvents` reset (`movingTimeout`, the fork's `setTimeout(0)` kept verbatim).
   These must fire while the render loop is PARKED, which is precisely what a raf one-shot cannot
   promise. The exemption is the plan's, and it is narrow: they schedule no rendering.
2. **Genuine UI-level timers** — the QueryBox 3s typing debounce.
3. Nothing else. The app-level drag `moved` flag, which used to be a `setTimeout(0)`, is a
   zero-duration `raf.animate` one-shot.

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
- `before(cb)` / `after(cb)` — the ONE-SHOT phase queues. Both FIFO, both handed the tick's own
  `(dt, now)`. The tick order is:

  ```
  before queue  →  registered callbacks (insertion order)  →  after queue
  ```

  `before(cb)` runs at the very TOP of the NEXT tick; posted mid-frame (even from inside the
  before-flush) it lands on the frame after — each flush snapshots its queue at flush start.
  Posting while parked WAKES the loop: a before is a promise of a frame. `after(cb)` runs at the
  very END of the CURRENT frame when posted from inside one (a registered callback, a before, an
  animation tick), at the end of the NEXT frame when posted outside (waking a parked loop); a
  post from inside the after-flush spills to the next frame. The loop never self-stops while
  either queue is non-empty — a queues-only wake runs one tick, flushes, and stops.

  **The park nuance**: "end of the frame" is the STORE's end — after it has iterated its
  registrations — not the end of any one callback's body. GraphView's park decision happens
  INSIDE its frame callback, so an `after` posted by that frame (labels/park logic included)
  still runs the same tick at store level, even on the tick that parks. Symmetrically, a
  `before` posted on the parking tick holds the store open for exactly one more flush-only tick.
- `createRafLoop(scheduler?)` — the injected-scheduler seam node tests drive manually; the shared
  `raf` export is the app's singleton.
- `useRAF(id, fn, enabled?)` (`src/hooks/useRAF.ts`) — lifecycle-bound registration for React
  consumers: latest-fn ref (re-renders never re-register), StrictMode-safe. GraphView
  deliberately does not use it — its frame parks itself by leaving the store.

## The owned modules (what each one is authoritative for)

The ectomy's organising principle: **one authority per concern, no second opinion**.

- **`render/settings.ts` — THE FEEL SEAM.** Every pinned gesture/feel constant lives here and
  nowhere else: wheel notch ratio and its 250ms `quadraticOut`, the 50ms same-direction drop
  window, double-click 2.2×/200ms, pan inertia, drag tolerances, stage padding, min edge
  thickness, AA feather, camera clamps, label fonts and margins. Frozen, typed, each pin citing
  the fork line it was transcribed from. **If a future session needs the wheel to feel different,
  this file is the only place to touch.** (See the standing order: feel changes are gated behind
  an excruciating-detail spec — parity is not a bug.)
- **`render/viewTransform.ts` — THE COORDINATE AUTHORITY.** Every world↔viewport conversion in the
  app goes through it: `worldMatrixFromFrame`, `worldToViewport`/`viewportToWorld`,
  `viewportToFramedGraph`, `getViewportZoomedState`, `scaleSize`, and the closed-form
  `viewportAffine(frame)` that replaced three `graphToViewport` probes. Pure and node-testable —
  it takes a caller-supplied `ViewFrame` instead of reading mutable instance state, which is why
  the projection can no longer pair a live camera with a frame-old normalization. **Both
  documented torn-transform windows died here**, permanently.
- **`graph/graphStore.ts` — THE CONTAINER.** CSR arrays, no Apache-Arrow tables (the fork built
  two per swap that nothing read), no emitter. Invariant #1 is retention by reference:
  `getNodeAttributes(id)` returns the EXACT object passed in, so the drill path's union graph and
  its source move together. Invariant #2 is CSR-order edge iteration: **paint order = pick order =
  palette order**. Invariant #3: structure is immutable — a structural change is a new store.
- **`render/styleResolver.ts` — THE STYLING AUTHORITY.** One resolver body (the old inline
  `nodeReducer`) serves both the display pipeline and the picking size lookup, so what is picked
  is exactly what is drawn, mid-band and mid-drill included.
- **`render/displayPipeline.ts` — THE FILL.** `fillFrame` replaces sigma's `process()`: one node
  pass and one CSR edge pass writing straight into typed arrays, zero allocations per frame.
  Positions are written RAW WORLD with normalization folded into `u_matrix`, so **a bbox ease
  alone never forces a buffer refill**.
- **`render/renderer.ts` — THE FAÇADE.** Owns the layer stack, two GL contexts and three
  programs, the pipeline, the two 2D canvases, the Camera, and the resize/DPR discipline. It owns
  **no scheduling of any kind**: `render()` is synchronous and happens exactly when the frame
  calls it. Captors and the dispatcher stay OUTSIDE (see the module header for why).

### The layer stack

`LAYER_ORDER = ['edges', 'edgeLabels', 'nodes', 'overlay', 'mouse']` — **2 GL + 2 canvas + 1 div**,
down from the fork's 3 GL + 4 canvas. Edge labels sit UNDER the discs, preserving the fork's
z-semantics. Hover is painted entirely in the 2D overlay; the fork's separate `hoverNodes` GL
context is gone (it re-drew a disc our 2D callback already painted identically).

## The picking story (GPU readback → CPU + per-frame cache)

**What the fork did.** `getNodeAtPosition` (sigma.ts:380) and `getEdgeAtPoint` (:702) answered
"what is under this pixel?" by reading ONE pixel back from a picking framebuffer
(`getPixelColor` → `gl.readPixels`, utils/colors.ts:292-309) and mapping its ID-encoded colour
through `itemIDsIndex`. Their callers are the hottest input paths in a renderer: EVERY captor
event dispatch (sigma.ts:517/:526 — wheel, click, down, up, doubleClick, rightClick) and the
hover pass on EVERY mousemove (:421/:434/:445). A synchronous `readPixels` is a full CPU↔GPU
pipeline stall; the flame chart showed 1.05ms per wheel tick, and the visible slice understated
the damage. Worse, the buffer was drawn EAGERLY: every `Program.render()` drew the scene a second
time under `#define PICKING_MODE` (program.ts:334-347), and every `render()` re-allocated the
picking textures first.

**None of it was ported.** The owned programs have no picking mode, no `a_id` attribute (the node
instance stride is 4 floats, not 5), no picking framebuffer, no picking textures. There is no
second draw of anything.

**What serves picking instead.** `src/lib/cpuPicking.ts` — pure, tested, adapted from
unstoppable's `packages/field/src/camera/picking.ts`. Parity rules, verified against the fork:

- **Node**: screen distance ≤ drawn radius = `size / sqrt(cameraRatio)` (`scaleSize`, with this
  app's `zoomToSizeRatioFunction: Math.sqrt` + `itemSizesReference: "screen"`). No extra
  tolerance — the picking fragment shader had none (node-circle/frag.glsl.ts:18-22).
- **Edge**: distance-to-segment ≤ drawn half-width = `max(size / sqrt(ratio), minEdgeThickness
  1.7)` (edge-clamped/vert.glsl.ts:41; settings.ts:134) — the fork's only slop was that floor.
- **Hidden** items never hit (the programs zeroed their picking slots); sizes resolve through
  `styleResolver.sizeOf`, so mid-band and mid-drill sizes pick exactly as drawn.
- **Precedence** node > edge > stage, in `interactionDispatcher`, where the fork kept it.
- **Tie-break**: last-drawn wins (the picking buffer's overdraw under ONE/ONE_MINUS_SRC_ALPHA);
  no zIndex in this app, so paint order = graph order (CSR order for edges), and the CPU scans
  run last-hit-wins in that same order.
- **Accepted gaps** (documented in `cpuPicking.ts`): the arrow head's wider flanks near the target
  pick as the uniform-width centreline; segment ends are round where the GL quad is square; the
  fork's answers were quantized ~2 CSS px by its downsized buffer where ours are exact.

**The staleness contract.** Queries are served through `src/input/pickCache.ts` — a cache
`{gen, px, py, node, edge}`: a query within 1px of the cached position whose generation is
current-or-previous answers O(1); anything else runs the CPU scan on demand (microseconds) and
refills the cache. The frame bumps the generation once per tick (step 0), so a parked picture's
cache serves forever — parked means nothing can move — while a running picture expires it after
one frame. Answers may therefore be ≤1 frame stale: the same record-and-wake contract every input
here lives under (the fork had its own version — the picking buffer held the last RENDERED frame).
A `raf.before` hook precomputes the pick at the latest pointer position once per frame, armed by
the pointer-move recorder (only while the loop runs) and by the frame's camera-reading branch (a
camera move changes what a stationary pointer is over); the hook never re-posts itself, so a
stationary pointer cannot hold the loop awake, and pointer movement over a PARKED picture resolves
purely on demand without waking anything.

## The inbox pattern (`src/lib/frameInbox.ts`)

Hot input handlers (camera `updated`, drag `moveBody`) are record-and-wake: post the latest
reading to a one-slot mailbox, wake the loop; the frame consumes each inbox at most once per tick.
The camera reading carries `{ ratio, animating }` captured at event time — because the reading
outlives the event and the band-demotion gate must judge the flag it was taken under.

**The load-bearing camera invariant**: the zoom publisher's band demotion acts only on a reading
taken with `isAnimated() === false`, relying on the final `updated` of any camera animation
arriving at rest. The fork guaranteed this by nulling `nextFrame` BEFORE the final `setState`
(camera.ts:202-204). `render/camera.ts` reproduces it natively: `tweenLive` drops, THEN the final
`setState` emits, THEN the completion callback runs. This used to be an instance patch defending
an invariant; it is now simply how the class is written.

## The frame (`frame()` in `GraphView.tsx`)

```
0. bump the picking generation; consume the highlight flag
1. consume inboxes   (camera → band targetP + zoom publisher; drag → mapping + pin;
                      a consumed camera reading re-arms the pick precompute)
2. layout.tick()
3. positions → attrs (writePositions | applyBandFrame + applyBandEdgeFrame)
4. stepTransition    (ghosts + scalar channels)
5. bbox aim/ease     → renderer.setViewFrame(bbox)  (atomic; + the pending fit)
6. THE RENDER DECISION:
     highlights-only tick (flag set; settled; no readings; no fit; no owed render)
       → renderer.renderHighlightsOnly()   — the 2D overlay hover pass alone
     otherwise
       → renderer.render()                 — the ONE synchronous paint of the frame
7. runLabelPass()    — post-render state; runs on both paths
8. park when settled && inboxes empty && flag clear && no owed render
```

The frame receives `(dt)` from the loop (it no longer measures its own). The one sanctioned second
repaint survives: on the parking frame, a changed label set is repainted before the park.

**Why the label pass runs after the paint**: the affine must read the bbox and dimensions AFTER
this frame's writes (the bbox ease lands there), or it projects last frame's picture. Since E1
both halves consume the same live frame, so there is no torn window left to order around — only
this freshness requirement.

## Wake sources (`wakeLoop`, the only wake mechanism)

- The **camera inbox** post (pan, zoom, every camera-tween tick — the tween rides the loop as a
  registration, so its emissions originate inside our own tick).
- The **highlight-dirty** callback from `interactionDispatcher` (hover enter/leave-node,
  stage-leave).
- The renderer's **`resize`** event (labels re-rank against the new viewport).
- **Hover** (`enterEdge`/`leaveEdge`).
- The **drag inbox** post (`moveBody`), and `endDrag`'s cool-down after a released drag.
- The **seed effect** (mount and every graph swap) and the **layoutParams reheat** effect.
- The **style effect** (label competition re-run after a prop repaint).

Not wake sources but registrations of their own, under this mount's reserved ids: the camera
tween (`:camtween`) and the click-flag one-shot (`:clearmoved`) — both cancelled in the
construction effect's teardown.

**Notably absent**: there is no longer a "scheduler redirect" wake. The renderer schedules
nothing, so nothing internal can ever owe a render behind the frame's back.

Also NOT a wake source: the picking machinery. The pointer-move recorder is a bare ref write, and
the pick precompute rides `raf.before` only while the loop is already running (or a camera reading
was just consumed). A pointer moving over a parked picture answers on demand from the CPU scan and
wakes nothing; the one residue is that a precompute posted on the parking tick holds the store
open for a single flush-only tick.

## Flame-chart expectations (what a profile of the built app should show)

- **One rAF callback per frame, total** — the store's `tick`, whatever is animating.
  `grep -rn "requestAnimationFrame" src/` finds exactly one call site: the store's own `tick`.
- **Wheel zoom**: the wheel EVENT is captor math + `camera.animate` setup + our O(1) handlers
  (inbox post, disarm, pick cache read or a microsecond CPU scan) — **zero picking-buffer reads,
  zero GPU readback, zero `readPixels` anywhere in the binary**. The camera tween's easing and
  `setState` appear INSIDE our tick.
- **Every render is three instanced draws**: edge bodies, arrow heads, node discs. No second
  picking pass, no picking-texture reallocation.
- **A settling run allocates nothing per frame** in the fill: `fillFrame` writes typed arrays
  through reusable scratch structs. The fork allocated, per rendered frame per node, an
  `Object.assign({}, attrs)` + a fresh reducer result + a labelGrid insert + a
  `framedGraphToViewport` result.
- **A bbox ease alone does not refill a buffer** — it changes `u_matrix` only.
- **Hover on a parked graph**: one flag write + wake at event time; one loop tick running the 2D
  overlay hover pass; re-park. No reducer sweep, no full paint.
- **Parked idle**: zero rAF callbacks, zero timers.

## The pinned gesture table

The authority on WHAT is pinned is Part 2 of `docs/sigma-ectomy-plan.md` (the standing-order
compliance table: wheel notch ratio and delta extraction, zoom animation duration/easing, the
same-direction drop window, the no-op guard, double-click, pan, inertia, click-vs-drag tolerance,
`mousemove` vs `mousemovebody`, `sigmaDefaultPrevented` ordering, touch, camera defaults and
clamps, the `isAnimated` invariant). The authority on WHERE each value lives is
**`src/render/settings.ts`** — one file, frozen, every constant citing its fork line.

Deliberate divergences, all documented in code: the tween starts next tick (the fork ran its first
step synchronously — a t≈0 no-op); the drag flag clears via a zero-duration raf one-shot; the
captor's `movingTimeout`/`doubleClickTimeout` stay `setTimeout` under the input-path exemption.
WebKit momentum wheel events are treated as notches, exactly as the fork did — **parity means do
NOT "fix" this.**

### One retained fork name

`sigmaDefaultPrevented` / `preventSigmaDefault` keep the fork's spelling in `src/input/`. They are
not a dependency — they are the event contract's vocabulary, and their exact ordering against the
hover emit is a pinned parity row. Renaming them would buy nothing and would un-anchor the port
from the citations that prove it faithful.

## Fork citations

Ported modules carry a `FORK CITATIONS` header naming the source:
**https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de)**, paths relative to
`packages/sigma/src/`. The fork is no longer a dependency and no longer exists in the tree; those
`file:line` numbers are **frozen at the state the code was ported from** and are deliberately not
re-verified against upstream drift. They document provenance, not a live contract.

## What died — the official ledger

The plan's Part 9 prize list, with the measured numbers.

| # | Prize | Result |
|---|---|---|
| 1 | All five instance patches | **Gone** — each became the implementation (scheduler redirect, camera tween, `isAnimated`, highlight redirect, picking redirect) |
| 2 | The vendor shim (`src/vendor/sigma-runtime.js`) | **Gone** |
| 3 | `.deps` — setup.sh + CI lose a monorepo clone+build | **Gone**: setup dropped **44.9s** of wall clock (clone 5.0s + `npm ci` 31.5s + build 8.4s) and **827MB** of disk (740MB of it the fork's own `node_modules`). Fresh `npm run setup` now **10.2s**, all of it native-library downloads. CI lost three stanzas across two jobs. |
| 4 | `process()`'s per-node object churn | **Gone** — typed-array writes; bbox eases no longer force buffer refills |
| 5 | Picking scaffolding | **Never ported** — no picking programs, framebuffers, textures, or `a_id` |
| 6 | 3 GL + 4 canvas contexts | **Now 2 GL + 2 canvas** (+1 mouse div) |
| 7 | Bundle −90–120KB (estimated) | **−148,361 bytes raw / −38,097 gzip — beat the estimate** (see below) |
| 8 | Both torn-transform windows | **Gone permanently** — one `ViewFrame` feeds both halves of every projection |

### Bundle, measured

`npm run build:frontend`, main chunk (`dist/assets/index-*.js`), production build:

| Point | Raw bytes | Gzip bytes |
|---|---|---|
| Pre-ectomy baseline (`4a8ff42`) | 640,957 | 180,453 |
| After E5, the cutover (`b1d721e`) | 498,948 | 144,369 |
| After E6, the deletion | **492,596** | **142,356** |
| **Total delta** | **−148,361 (−23.1%)** | **−38,097 (−21.1%)** |

E6's own increment (−6,352 raw / −2,013 gzip) is the node `events` polyfill — which turned out to
be in the bundle only because the sigma dependency dragged it in — plus the deleted
`SIGMA_SETTINGS` shelf-ware and the GraphStore emitter base. `render/camera.ts` and
`render/renderer.ts` now extend the owned `TypedEmitter` from `src/input/captorUtils.ts`; nothing
in `src/` imports a node builtin any more.

### Also gone, with no successor

labelGrid / `getLabelsToDisplay` (label selection is upstream, ours) · zIndex · graph-event
bindings (10 of them, none ever triggered) · `hideEdgesOnMove` / `hideLabelsOnMove` · the settings
mutation API · `cameraPanBoundaries` · compound programs · the two Apache-Arrow tables
`IcebugSigmaGraph` built per swap that nothing read.

## Upstream honesty

Deleting sigma answers the deferred fork-vs-upstream question as **full divergence**: there is no
fork to rebase, upstream sigma improvements stop being inheritable, and LadybugDB's intended
icebug-renderer integration story is foreclosed. Nothing concrete was lost on the day (the Arrow
tables were unread); the loss is the option. The surviving seam if that road reopens:
`src/graph/csr.ts` + `apache-arrow` stay.
