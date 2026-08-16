# RAF Unification Plan

> Status: DRAFT — ready for implementation review
> Created: 2025-01

## 1. Problem Statement

The BugScope graph visualization renders through **four independent `requestAnimationFrame` loops** that interleave unpredictably, causing:

1. **Double-render per frame** during normal operation: our `frame()` calls `repaint()` which invokes `renderer.refresh()` synchronously (executing the full Sigma render pipeline), and `refresh()` internally calls `scheduleRender()` which queues a second deferred render. So every frame paints twice.

2. **Three-rAF cascade during wheel zoom**: Sigma's `Camera.animate()` runs its own rAF chain for the 250ms zoom. Every ~16ms it calls `setState()` → emits `camera.updated` → two things fire:
   - Sigma's `bindCameraHandlers` → `scheduleRender()` → `renderFrame` rAF
   - Our `onCameraUpdated` → `scheduleLabelPass()` → `labelRafKey` rAF (when parked)
   
   Plus our main `frame()` loop fires if a band is active. **Three rAF callbacks compete for one browser frame.**

3. **Double-render during hover**: `enterEdge`/`leaveEdge` call `renderer.refresh({ schedule: true })`. Sigma's `handleMove` on every mousemove calls `scheduleHighlightedNodesRender()`. The highlight rAF is guarded (won't fire if `renderFrame` is pending), so this de-dupes — but the `refresh({ schedule: true })` still triggers its own deferred render, meaning hover highlights get an extra render pass.

4. **Parking gap**: when the layout settles, our frame loop parks (drops rAF registration). But Sigma's render loop has no knowledge that rendering has stopped. The only way to wake the loop is through camera events — a gap during which nothing moves but the user might expect visual feedback.

**Why this matters**: Wasted GPU cycles, jank during interactions (multiple rAF callbacks per frame means each gets only ~5ms of the 16.67ms budget), and unpredictable visual artifacts when the loops fall out of sync (e.g., label pass reading stale normalization during an ease).

## 2. Architecture Options

### Option A: Hijack Sigma's rAF (make our code drive the render)

**Concept**: Replace Sigma's `scheduleRender()` so that it does nothing — our `frame()` loop is the sole driver. We call `renderer.refresh()` synchronously from within our rAF, and Sigma never schedules its own renders.

**Sigma changes required**:
- `sigma.ts`: Make `scheduleRender()` a no-op (or remove it entirely). This is the critical change.
- `sigma.ts`: Remove `scheduleRefresh()` calls from `bindCameraHandlers`, `bindEventHandlers` (window resize), `setCustomBBox`, `setSetting`/`setSettings`. These all currently call `scheduleRender()` or `scheduleRefresh()`.
- `sigma.ts`: Change `refresh({ schedule: true })` → `refresh()` (force sync) in all graph event handlers. This includes `addNodeGraphUpdate`, `dropNodeGraphUpdate`, `updateNodeGraphUpdate`, `addEdgeGraphUpdate`, `updateEdgeGraphUpdate`, `dropEdgeGraphUpdate`, `clearEdgesGraphUpdate`, `clearGraphUpdate`, `eachNodeAttributesUpdatedGraphUpdate`, `eachEdgeAttributesUpdatedGraphUpdate`.
- `sigma.ts`: The `render()` method is kept; `scheduleRender()` and `scheduleRefresh()` become dead code.
- `sigma.ts`: Keep `renderHighlightedNodesFrame` and `scheduleHighlightedNodesRender()` — or convert them to sync calls from our frame.

**Our code changes required**:
- `SigmaGraphView.tsx`: Remove `scheduleLabelPass()` and the `labelRafKey` rAF slot entirely. The label pass runs inside `frame()` after repaint, which is already the correct order.
- `SigmaGraphView.tsx`: Remove `raf.remove(labelRafKey)` and `raf.add(labelPass, ...)` calls.
- `SigmaGraphView.tsx`: `repaint()` stays as `renderer.refresh()` — but it must now be the ONLY caller of refresh during a frame.
- `SigmaGraphView.tsx`: The `enterEdge`/`leaveEdge` handlers that call `renderer.refresh({ schedule: true })` can become `renderer.refresh()` (sync) since there's no competing deferred render anymore.
- `SigmaGraphView.tsx`: When parking, we no longer need to worry about Sigma having its own pending render — our single rAF loop handles everything.

**Pros**:
- Cleanest separation: ONE loop owns rendering. Our `frame()` is the source of truth.
- Label pass is guaranteed to run after render (same rAF callback, sequential).
- No interleaving between loops possible.
- Easiest to reason about: remove Sigma's scheduling, keep Sigma's rendering.

**Cons**:
- Requires modifying a substantial portion of `.deps/sigma.js/packages/sigma/src/sigma.ts` (~20 call sites of `scheduleRender`/`scheduleRefresh`).
- Camera animation still has its own rAF loop (`Camera.animate()`). We'd need to either suppress camera.updated during animation or accept that camera state updates but our loop drives the render.
- If any future code calls `scheduleRender()` directly, it becomes a no-op silently — debugging could be confusing.

### Option B: Feed Sigma's rAF (hook into Sigma's scheduleRender lifecycle)

**Concept**: Instead of hijacking, we inject our logic INTO Sigma's existing `render()` pipeline. We override or wrap `render()` to insert our layout tick, position writes, and transition steps before Sigma does its WebGL draw.

**Sigma changes required**:
- `sigma.ts`: Add a hook mechanism — e.g., `beforeRender()` and `afterRender()` lifecycle callbacks that Sigma calls inside its `render()` method.
- `sigma.ts`: Or, expose `process()` as a public method that our code can call between `resize()` and `clear()`.
- `sigma.ts`: Keep `scheduleRender()` as the rAF trigger; we register with it instead of maintaining our own loop.
- `sigma.ts`: The camera animation rAF is kept as-is — it updates camera state, and the `updated` event triggers `scheduleRender()`, which fires our combined callback.

**Our code changes required**:
- `SigmaGraphView.tsx`: Rewrite `frame()` to be the callback that Sigma's `scheduleRender()` triggers.
- `SigmaGraphView.tsx`: Replace our `raf.add(frame, { id: rafKey })` with calling `renderer.scheduleRender()` directly.
- `SigmaGraphView.tsx`: Label pass stays in `frame()` after the render completes.
- `rafLoop.ts`: Possibly simplified — if Sigma's loop drives everything, we might not need our own loop at all, or we keep it as a thin wrapper.

**Pros**:
- Minimal code removal: we ADD to Sigma rather than subtract.
- Sigma's existing guards (debounce, highlight rAF guard) still work.
- Less risky: existing Sigma code paths are preserved.

**Cons**:
- We're injecting into a black box. The order of operations inside `render()` is fixed (resize → process → clear → draw → labels → highlights). Our position writes must happen BEFORE `process()` which happens BEFORE `clear()`. But our layout tick needs to happen BEFORE that too. This creates ordering constraints.
- `process()` rebuilds the normalization function from `customBBox || nodeExtent`. If we write positions before `process()`, the normalization will see our new positions — good. But if we write positions AFTER `process()` (which happens inside `render()`), they're too late for normalization but in time for WebGL draw — which is what we currently do, and it works.
- The label pass probes `graphToViewport` which depends on normalization rebuilt inside `process()`. If our render hook fires BEFORE `process()`, the probe is stale. If AFTER, the render has already painted last frame's data. We need the label pass AFTER the full render, which means we can't hook inside `render()` — we'd need a `postRender()` hook or similar.
- More invasive Sigma changes for hooks.

### Option C: Unified external loop (ONE rAF that owns both logic AND forces Sigma to render) ★ RECOMMENDED

**Concept**: A single rAF loop (ours, in `rafLoop.ts`) drives everything. On each frame:
1. Tick our force layout
2. Write positions to attribute objects
3. Step transitions / band presence / bbox easing
4. Call `renderer.refresh()` — which is now the ONLY render trigger
5. Run label pass
6. Park if at rest

Sigma's internal rAF scheduling is completely bypassed. We make Sigma's `refresh()` always synchronous (never deferred) by removing all `scheduleRender()` calls, and we call it explicitly from our loop.

This is the same as Option A in spirit, but with a key difference: we don't try to eliminate Sigma's `scheduleRender()` entirely. Instead, we **redirect it**: we override `scheduleRender()` to set a flag, and our unified loop checks that flag. If set, we call `refresh()` synchronously and clear the flag. This preserves the API surface (any code calling `scheduleRender()` works), but channels all rendering through ONE loop.

**Sigma changes required**:
- `sigma.ts`: Add a private `_renderRequested: boolean` flag.
- `sigma.ts`: Change `scheduleRender()` to set `_renderRequested = true` and schedule a rAF that calls `_doRender()` (not `render()` directly).
- `sigma.ts`: Change `_doRender()` to:
  1. Check if `_renderRequested` — if not, return (the unified loop already rendered).
  2. Clear `_renderRequested`.
  3. Execute the full render pipeline (same as current `render()`).
- `sigma.ts`: Add a public `forceRender()` method that calls `_doRender()` synchronously and clears `_renderRequested`. This is what our unified loop calls.
- `sigma.ts`: OR simpler: just make `scheduleRender()` a no-op and rely on our explicit `refresh()` calls. The callers of `scheduleRender()` are all internal to Sigma anyway.

Actually, the simplest approach within Option C:

- `sigma.ts`: Make `scheduleRender()` a no-op (just return `this`).
- `sigma.ts`: Remove `scheduleRefresh()` calls from all internal handlers.
- `sigma.ts`: Keep `render()` and `refresh()` as public APIs, always synchronous.
- `sigma.ts`: The camera's `animate()` rAF chain is unchanged — it updates camera state and emits `updated`, but rendering happens only when we explicitly call `refresh()`.

**Our code changes required**:
- `SigmaGraphView.tsx`: The `frame()` callback stays largely the same shape but loses the double-render:
  - Remove `scheduleLabelPass()` / `labelRafKey` rAF slot
  - `repaint()` stays as `renderer.refresh()` (synchronous, no deferred render)
  - Label pass runs immediately after `repaint()`
- `SigmaGraphView.tsx`: The `enterEdge`/`leaveEdge` handlers that call `renderer.refresh({ schedule: true })` become `renderer.refresh()` (sync).
- `SigmaGraphView.tsx`: The `onCameraUpdated` handler still calls `scheduleLabelPass()` for the parked case — but that function becomes a no-op since we removed the label rAF slot. Instead, on camera update during parking, we simply wake the main loop (`startLoop()`).
- `SigmaGraphView.tsx`: On camera update, instead of `scheduleLabelPass()`:
  ```
  const band = bandRef.current
  if (band) {
    // compute targetP...
    if (target !== band.targetP) {
      band.targetP = target
      startLoop()
    }
  } else {
    // Not in a band: if parked, wake the loop to update labels
    if (!loopRunningRef.current) startLoop()
  }
  ```
- `SigmaGraphView.tsx`: Remove all references to `labelRafKey`, `labelPass`, `scheduleLabelPass`.

**Pros**:
- Single source of truth for rendering: one loop, one rAF callback.
- No double-render: `refresh()` is called exactly once per frame (from `frame()`), and never deferred.
- No interleaving: camera animation updates state but doesn't trigger renders.
- Label pass is guaranteed to run after render (same callback, sequential code).
- Minimal behavioral change to existing code: `frame()` shape is preserved.
- Parking semantics are clean: when the loop parks, NOTHING is scheduled. Camera events re-arm it.

**Cons**:
- Still requires removing `scheduleRender()` calls from ~15 call sites in Sigma.
- The camera animation rAF chain still fires (every ~16ms for 250ms on wheel zoom), updating camera state. This is "wasted" rAF work but it's cheap (just math + setState + event emit) compared to rendering.
- If someone later adds a call to `scheduleRender()` without updating the unified loop plan, it silently does nothing.

## 3. Recommended Approach

**Option C: Unified external loop with Sigma's scheduling nulled.**

This is the right approach because:

1. **The problem is fundamentally about loop ownership, not rendering mechanics.** Sigma's render pipeline (resize → process → clear → draw → labels → highlights) works correctly. Our layout tick → position write → transition → bbox easing → repaint → label pass also works correctly. The problem is that two independent loops are running these sequences in parallel, interleaving their effects unpredictably.

2. **Option A and C are nearly identical in implementation.** The key distinction is that Option C emphasizes the unified loop as the driver, while Option A emphasizes nullifying Sigma's scheduling. In practice, the implementation is the same: we call `refresh()` from our loop and make Sigma's `scheduleRender()` a no-op.

3. **Option B is fundamentally flawed** because of the ordering constraint: our label pass must run AFTER the full render (it probes `graphToViewport` which depends on normalization rebuilt inside `process()`). But our position writes must happen BEFORE the render (so the renderer sees new positions). There's no clean way to inject both before and after into Sigma's `render()` pipeline without adding `beforeRender()` and `postRender()` hooks — which is more invasive than simply removing `scheduleRender()`.

4. **The camera animation rAF is a non-issue.** Yes, `Camera.animate()` runs its own rAF during wheel zoom. But this rAF only does math (interpolate camera state) + `setState()` + event emit. It does NOT render. The render happens once when our unified loop fires `refresh()`. The camera animation's rAF is cheap and correct — it's just updating state.

## 4. Detailed Implementation Steps

### Phase 1: Nullify Sigma's internal rAF scheduling

**File: `.deps/sigma.js/packages/sigma/src/sigma.ts`**

1. **Make `scheduleRender()` a no-op.**
   - Change `scheduleRender()` to return `this` immediately without setting `renderFrame`.
   - Keep the method signature unchanged for API compatibility.

2. **Make `scheduleRefresh()` a no-op that delegates to `refresh()`.**
   - Change `scheduleRefresh()` to call `this.refresh(opts)` directly (synchronous) instead of `this.refresh({ ...opts, schedule: true })`.

3. **Remove `scheduleRender()` calls from camera handlers.**
   - `bindCameraHandlers()`: Replace `this.scheduleRender()` with nothing. The camera `updated` event will be handled by our `onCameraUpdated` which drives our loop.

4. **Remove `scheduleRender()` calls from `setCustomBBox()`.**
   - Line ~2343: After setting `this.customBBox`, remove `this.scheduleRender()`. The bbox change is handled by our `frame()` loop which calls `applyBBox()`.

5. **Remove `scheduleRefresh()` calls from settings updates.**
   - `setSetting()` line ~1939: Remove `this.scheduleRefresh()`.
   - `setSettings()` line ~1970: Remove `this.scheduleRefresh()`.
   - These are rarely called in our codebase (settings are set at construction time).

6. **Keep `scheduleRender()` in `refresh()` — but make it a no-op.**
   - Line ~2121: `if (schedule) this.scheduleRender(); else this.render();`
   - After step 1, `scheduleRender()` is a no-op. So `refresh({ schedule: true })` becomes `refresh({ schedule: false })` effectively.
   - We should also change the callers to pass `schedule: false` (see Phase 2).

7. **Remove `scheduleRefresh()` call from window resize handler.**
   - `bindEventHandlers()` line ~405: Replace `this.scheduleRefresh()` with nothing. Resize is handled by our `onCameraUpdated` → `startLoop()` path, and the resize event also fires our label pass.

**File: `.deps/sigma.js/packages/sigma/src/sigma.ts` — Optional cleanup**

8. **Remove `renderFrame` field and related cleanup.**
   - Line 179: Remove `private renderFrame: number | null = null;`
   - Lines ~2134-2138: Remove the entire `scheduleRender()` implementation body (it's already a no-op from step 1).
   - Lines ~2380-2382: Remove the `cancelAnimationFrame(this.renderFrame)` from `kill()`.

### Phase 2: Update our code to call refresh synchronously

**File: `src/components/SigmaGraphView.tsx`**

9. **Remove the label rAF slot entirely.**
   - Remove `const labelRafKey = \`${rafKey}:labels\`` (line ~230)
   - Remove `const labelRafKeyRef = useRef(labelRafKey)` (line ~234)
   - Remove `const labelSlot` and its usage in the construction effect's cleanup (line ~990)

10. **Remove `labelPass` and `scheduleLabelPass` functions.**
    - Remove the `labelPass` useCallback (line ~362-367)
    - Remove the `scheduleLabelPass` useCallback (line ~370-373)
    - Remove the `scheduleLabelPassRef` ref and its associated `useEffect` (lines ~376-378)

11. **Replace `scheduleLabelPass()` calls with direct loop wake-up.**
    - In `onCameraUpdated` (line ~1015): Replace `scheduleLabelPassRef.current()` with `startLoop()` (the main loop handles both position updates and label pass).
    - In the resize handler (line ~1023): Replace `scheduleLabelPassRef.current()` with `startLoop()`.

12. **Remove `scheduleLabelPass()` from the style effect.**
    - Line ~1137: Remove the `scheduleLabelPass()` call at the end. Instead, add the label update to the main loop's responsibility. Or: since this effect runs on prop changes (graph, labelBudget, focusedNodeId, etc.), and the main loop will handle labels every frame, this call is redundant. If the loop is not running, call `startLoop()` instead.

13. **Update `enterEdge`/`leaveEdge` handlers to call sync refresh.**
    - Lines ~953-957: Change `renderer.refresh({ schedule: true })` to `renderer.refresh()`.
    - Since `scheduleRender()` is now a no-op (step 1), this is functionally the same but makes intent clear.

14. **Update the parked-camera gap handling.**
    - The current code has a sophisticated `scheduleLabelPass` for when the loop is parked. With the unified loop, parking is simpler: camera events wake the main loop, which runs the full frame (including label pass). Remove all `loopRunningRef` checks that gate `scheduleLabelPass`.

15. **Simplify the `frame()` callback's parking logic.**
    - The current `parking` check calls `repaint()` then `runLabelPass()` then parks. This is correct and stays.
    - But the `if (labelsChanged) repaint()` after parking is now unnecessary: the label pass is part of the frame, so after parking the label set is already painted. Remove this double-repaint.

### Phase 3: Wire camera events to drive the unified loop

**File: `src/components/SigmaGraphView.tsx`**

16. **Rewrite `onCameraUpdated` to drive the unified loop.**
    ```
    const onCameraUpdated = (state: CameraState) => {
      const band = bandRef.current
      if (band) {
        const target = bandProgress(band.geometry.enter, band.geometry.top, altitudeFromCameraRatio(state.ratio))
        if (target !== band.targetP) {
          band.targetP = target
          startLoop()
        }
      } else {
        // Not in a band: camera movement means labels may need updating.
        // If the loop is already running, it'll handle labels this frame.
        // If parked, wake it.
        if (!loopRunningRef.current) startLoop()
      }
      latestPropsRef.current.onCameraRatio?.(state.ratio, camera.isAnimated())
    }
    ```

17. **Ensure `startLoop()` is called from all necessary places.**
    - Drag start: already calls `startLoop()` (line ~1093). ✓
    - Drag end: already calls `startLoop()` (line ~1067). ✓
    - Graph swap seed effect: already calls `startLoop()` (line ~936). ✓
    - `layoutParams` change effect: already calls `startLoop()` (line ~941). ✓
    - Camera update (new): step 16 adds `startLoop()`. ✓
    - Resize (new): step 11 adds `startLoop()`. ✓

### Phase 4: Verify camera animation doesn't cause double-render

**File: `.deps/sigma.js/packages/sigma/src/core/camera.ts`**

18. **Verify that `Camera.animate()` does NOT call `scheduleRender()`.**
    - Reading the code: `animate()` calls `setState()` which emits `updated`. It does NOT call `scheduleRender()` directly.
    - The `bindCameraHandlers()` in `sigma.ts` catches `updated` and calls `scheduleRender()`. But we nulled that in step 3.
    - **Result**: Camera animation updates state but does NOT trigger any render. Our unified loop will render when it fires (which is after the camera animation completes, or during it if a band is active and the loop is awake).

19. **Ensure the unified loop's `repaint()` during a camera animation doesn't conflict.**
    - During wheel zoom, camera.animate fires ~15 times over 250ms, each updating camera state.
    - If a band is active, `onCameraUpdated` calls `startLoop()`, which registers our `frame()` callback.
    - Our `frame()` calls `repaint()` which calls `renderer.refresh()` — this is ONE render per browser frame.
    - Camera.animate's rAF fires every frame too, but only updates state.
    - **Result**: One render per frame, driven by our loop. Camera state is current. No double-render.

### Phase 5: Handle the `renderHighlightedNodesFrame` edge case

**File: `.deps/sigma.js/packages/sigma/src/sigma.ts`**

20. **Convert hover highlight rendering to be driven by our unified loop.**
    - Sigma's `scheduleHighlightedNodesRender()` runs a separate rAF for hover highlights.
    - In our unified loop, hover highlights are rendered as part of `render()` (line ~1407: `this.renderHighlightedNodes()` is called at the end of `render()`).
    - Since our loop calls `refresh()` → `render()`, the highlights are rendered every frame our loop runs.
    - Sigma's `scheduleHighlightedNodesRender()` is now redundant. We can either:
      - a) Leave it as dead code (safe, no harm).
      - b) Remove it entirely for cleanliness.
    - **Recommendation**: Leave it as dead code for now. It's guarded (`renderHighlightedNodesFrame || renderFrame`) so it won't fire if `renderFrame` is set — but since `scheduleRender()` is a no-op, `renderFrame` is never set, so the guard is meaningless. The highlight rAF would fire if `enterNode`/`leaveNode`/`enterEdge`/`leaveEdge`/`leaveStage` handlers call `scheduleHighlightedNodesRender()`.

21. **Update Sigma's event handlers that call `scheduleHighlightedNodesRender()`.**
    - `bindEventHandlers()`: The `handleMove` handler calls `scheduleHighlightedNodesRender()` on node enter/leave.
    - `bindEventHandlers()`: The `handleLeave` handler calls `scheduleHighlightedNodesRender()` on node/edge leave.
    - These should become no-ops or sync calls to `renderHighlightedNodes()`. Since our unified loop already renders highlights every frame (via `refresh()` → `render()` → `renderHighlightedNodes()`), these calls are redundant.
    - **Option**: Replace `scheduleHighlightedNodesRender()` with nothing. The highlights will be rendered on the next frame our loop runs.

    Actually, there's a subtlety: during a hover, the user might not be interacting with the graph in a way that triggers our loop (e.g., the loop might be parked at rest). In that case, removing the highlight rAF would mean hover highlights never appear.

    **Solution**: During parking, when a hover happens, we need to wake the loop. The simplest fix: in the unified loop's parked state, if `enterNode`/`leaveNode`/`enterEdge`/`leaveEdge` fires, call `startLoop()`.

    This means the `scheduleHighlightedNodesRender()` in Sigma CAN stay as-is — it'll trigger `renderHighlightedNodesFrame` rAF, which renders the highlights. Our loop, when woken by a camera event or other reason, will do a full `render()` including highlights. The two might briefly overlap on the first frame after wakeup, but `render()` is idempotent so the overlap is harmless (just one extra paint).

    **Revised recommendation**: Leave `scheduleHighlightedNodesRender()` intact. It's a lightweight rAF that renders only highlights (no nodes, no edges, no labels). When our unified loop runs, it does a full render including highlights. The overlap is one frame of redundancy, which is acceptable.

    **Alternative**: Convert `scheduleHighlightedNodesRender()` to a no-op, and in our `frame()` callback, after the main render, call `renderer.renderHighlightedNodes()` directly (bypassing the rAF guard). This ensures highlights are always up-to-date without a separate rAF.

22. **Decision on hover highlights**:
    - **Recommended**: Convert `scheduleHighlightedNodesRender()` to a no-op. In `SigmaGraphView.tsx`'s `frame()`, after `repaint()`, add a call to `renderer.renderHighlightedNodes()` (if any node is hovered). This ensures highlights are always in sync with the main render.
    - **Simpler alternative**: Leave `scheduleHighlightedNodesRender()` as-is. It's guarded by `renderFrame` which is never set (since `scheduleRender()` is a no-op). Wait — this means `scheduleHighlightedNodesRender()` will ALWAYS fire (the guard `if (this.renderHighlightedNodesFrame || this.renderFrame) return` — `renderFrame` is always null, so the guard never triggers). The highlight rAF fires independently of our loop.
    
    This is actually fine: the highlight rAF is lightweight (just canvas/WebGL for highlighted nodes). It doesn't cause double-render of nodes/edges/labels. The only redundancy is on the first frame our loop wakes up — it renders highlights twice. Acceptable.
    
    **Final decision**: Leave `scheduleHighlightedNodesRender()` as-is. The redundancy is minimal and self-correcting.

### Phase 6: Test and verify

23. **Test wheel zoom**: Scroll to zoom. Verify:
    - Camera animates smoothly (250ms).
    - Graph renders at 60fps (no stutter from double-render).
    - Band crossfade (if active) updates smoothly.
    - No jank from three rAF callbacks per frame.

24. **Test hover**: Hover over nodes and edges. Verify:
    - Highlight appears immediately (or within 1 frame).
    - Edge labels appear/disappear correctly.
    - No double-render.

25. **Test parking**: Let layout settle. Verify:
    - Loop parks (no rAF callbacks).
    - Zero GPU usage while idle (check browser devtools).
    - Pan/zoom wakes the loop.
    - Labels update during pan without loop waking.

26. **Test transitions**: Drill into a cluster. Verify:
    - Ghosts animate smoothly.
    - Color/size channels transition correctly.
    - No visual artifacts at transition boundaries.

27. **Test graph swaps**: Navigate between different cluster views. Verify:
    - Warm-seeded layout starts from the right position.
    - BBox ease doesn't jump.
    - Labels are correct on the first painted frame.

## 5. Edge Cases

### Wheel zoom (250ms camera animation)
- **Before**: Three rAF callbacks compete. Camera.animate rAF → renderFrame rAF → labelRafKey rAF.
- **After**: Camera.animate rAF updates state. Our unified loop fires once per frame (if a band is active, `startLoop()` is called on camera update). `refresh()` renders once.
- **Risk**: If the band is NOT active, `onCameraUpdated` won't call `startLoop()` (no targetP change). The loop is parked. Camera state changes but nothing renders. This is a problem — the user is zooming and the graph doesn't update.
- **Fix**: In `onCameraUpdated`, if the loop is parked AND the camera is animating, call `startLoop()`. This is already handled: `camera.isAnimated()` returns true during the zoom, and we can check this.

### Hover on parked graph
- **Before**: `scheduleHighlightedNodesRender()` fires independently.
- **After**: Same behavior — the highlight rAF fires. No change needed.
- **Risk**: None.

### Layout settling (parking)
- **Before**: Loop parks. Camera events wake it via `scheduleLabelPass()`.
- **After**: Loop parks. Camera events wake it via `startLoop()` (full loop).
- **Risk**: During a pan (which is a camera animation), the loop wakes and runs a full frame. This includes layout tick (no-op since settled), position write (no-op), transition (none), bbox easing (none), repaint (full render), label pass. The full repaint is necessary for the new camera state to be reflected. No double-render since `scheduleRender()` is a no-op.

### Graph swap during animation
- **Before**: The swap effect parks the loop, builds a new kernel, seeds positions, and starts the loop.
- **After**: Same behavior. The swap effect calls `startLoop()` in the seed effect.
- **Risk**: If a camera animation is in flight (wheel zoom) when the swap happens, the camera state might be inconsistent. The `fitPendingRef` is disarmed by captor wheel events, so this should be rare.

### Rapid prop changes
- **Before**: Each prop change triggers `scheduleLabelPass()` which queues a label rAF. Multiple prop changes within one frame are coalesced by the rAF debounce.
- **After**: Each prop change triggers `startLoop()` which registers the main frame callback. If already registered, the callback is replaced (rafLoop semantics). No double-render.
- **Risk**: None.

### Band demotion (camera zooms past band boundaries)
- **Before**: `onCameraUpdated` detects new `targetP`, calls `startLoop()`. The loop applies band frames. When the band unmounsts, the swap effect fires.
- **After**: Same behavior. `startLoop()` wakes the loop. The loop applies band frames. Swap effect fires when the band is done.
- **Risk**: None.

### Window resize
- **Before**: `scheduleRefresh()` is called, which schedules a deferred render.
- **After**: `startLoop()` is called from the resize handler. The loop runs `refresh()` which calls `resize()` internally (the first thing in `render()`).
- **Risk**: The resize event fires on the window, not on the rAF. If the user resizes rapidly, multiple resize events fire. But `startLoop()` is idempotent (replacing the same callback in rafLoop). The loop fires once per frame. Acceptable.

### Double-render from `refresh({ schedule: true })`
- **Before**: `refresh({ schedule: true })` calls `scheduleRender()` which queues a rAF. But if `refresh()` was also called synchronously, the render happens twice.
- **After**: `scheduleRender()` is a no-op. `refresh({ schedule: true })` is effectively `refresh({ schedule: false })` — just synchronous. No double-render.

## 6. Sigma Fork Impact

### Files to modify in `.deps/sigma.js/packages/sigma/src/`

1. **`sigma.ts`** — Primary change file:
   - `scheduleRender()`: Make no-op (return `this`).
   - `scheduleRefresh()`: Change to synchronous `refresh()` call.
   - `bindCameraHandlers()`: Remove `scheduleRender()` from camera updated handler.
   - `setCustomBBox()`: Remove `scheduleRender()` call.
   - `setSetting()` / `setSettings()`: Remove `scheduleRefresh()` calls.
   - `bindEventHandlers()`: Replace `scheduleRefresh()` in resize handler with nothing.
   - Optional: Remove `renderFrame` field, `scheduleRender()` implementation, and related cleanup in `kill()`.

2. **`core/camera.ts`** — No changes required.
   - The camera's own rAF loop (`animate()`) is fine as-is. It updates state and emits events. It doesn't trigger rendering directly.

3. **`rendering/`** — No changes required.
   - The rendering programs are unaffected by scheduling changes.

### What stays the same:
- `refresh()` method: Always works, always synchronous.
- `render()` method: Always works, always synchronous.
- Camera class: Always works, always emits `updated` on state change.
- `renderHighlightedNodes()` and its rAF guard: Left as-is (minimal overhead).

### What changes:
- `scheduleRender()`: No-op.
- `scheduleRefresh()`: Synchronous.
- Internal callers of `scheduleRender()`/`scheduleRefresh()`: No longer trigger deferred renders.
- The `renderFrame` internal field: Dead code (can be cleaned up).

### Risk of Sigma fork changes:
- **Low**: The changes are removals (scheduling), not additions. The core rendering pipeline (`refresh()` → `process()` → `render()`) is unchanged.
- **Medium**: If any future code adds `scheduleRender()` calls, they'll silently do nothing. Mitigation: add a DEV-only warning in `scheduleRender()`.

## 7. Risk Assessment

### High Risk

1. **Camera animation doesn't trigger renders** (mitigated by step 23 fix).
   - During wheel zoom with no band active, the loop is parked and the camera updates but nothing renders.
   - Fix: In `onCameraUpdated`, check `camera.isAnimated()` and call `startLoop()` if the loop is parked.

2. **Hover highlights stop updating** (mitigated by decision in step 22).
   - If `scheduleHighlightedNodesRender()` is converted to a no-op, and the loop is parked, hover highlights won't update.
   - Fix: Leave `scheduleHighlightedNodesRender()` as-is. It's lightweight and self-correcting.

### Medium Risk

3. **Graph event handlers bypass rendering**.
   - Sigma's graph event handlers (`nodeAdded`, `nodeDropped`, etc.) call `refresh({ schedule: true })`. After step 1, this is synchronous.
   - If the graph changes during a frame (e.g., nodes added while the loop is running), the synchronous `refresh()` might cause a render in the middle of our loop.
   - **Risk**: Low. Graph changes are rare during a running loop. When they happen, they're usually part of a transition or swap effect, which already controls the loop lifecycle.

4. **Window resize floods rAF**.
   - If resize events fire rapidly, `startLoop()` is called repeatedly. rafLoop replaces the callback, so only one fires per frame.
   - **Risk**: Low. rafLoop's replace-on-re-add semantics handle this.

5. **Label pass runs on stale data during rapid camera changes**.
   - The label pass probes `graphToViewport` which depends on the current camera state. If the camera changes between `refresh()` and `runLabelPass()` (in the same rAF callback), the probe reads the camera state that `refresh()` used.
   - **Risk**: None. `refresh()` reads the camera state and builds the matrix. `runLabelPass()` probes `graphToViewport` which uses the same matrix. They're consistent because they run in the same rAF callback, in order.

### Low Risk

6. **DEV-only warning in `scheduleRender()` causes console spam**.
   - If we add a console.warn in the no-op `scheduleRender()`, it might fire during development.
   - **Mitigation**: Only warn if called more than N times per second, or use `console.debug` in DEV mode.

7. **Edge case: `refresh()` called with `schedule: true` from Sigma's graph handlers**.
   - After our changes, `schedule: true` has no effect (it calls `scheduleRender()` which is a no-op).
   - **Risk**: Zero. The graph handlers already called `scheduleRender()` for the same reason (debounce). Now it's synchronous, which is actually BETTER (no extra rAF frame of latency).

## Summary of Changes

| Component | File | Change |
|-----------|------|--------|
| Sigma | `.deps/sigma.js/packages/sigma/src/sigma.ts` | `scheduleRender()` → no-op, `scheduleRefresh()` → sync, remove internal schedulers |
| Our loop | `src/components/SigmaGraphView.tsx` | Remove label rAF slot, simplify camera handler, call `startLoop()` from resize |
| Raf loop | `src/lib/rafLoop.ts` | No changes needed |
| Camera | `.deps/sigma.js/packages/sigma/src/core/camera.ts` | No changes needed |

## Implementation Order

1. Phase 1: Nullify Sigma's rAF scheduling (safest first, no behavioral change to our code)
2. Phase 2: Remove our label rAF slot (removes dead code, simplifies our loop)
3. Phase 3: Wire camera events to drive the unified loop (makes camera events actually trigger renders)
4. Phase 4-5: Handle hover highlights and verify camera animation
5. Phase 6: Test all scenarios

Each phase is independently verifiable:
- After Phase 1: Double-render is eliminated. Camera animation still works (but doesn't trigger renders — see Phase 3).
- After Phase 2: Label rAF slot is removed. Labels still update during the frame loop.
- After Phase 3: Camera events trigger renders. Parking and wakeup semantics are correct.
- After Phase 4-5: Hover highlights work. Wheel zoom is clean.
- After Phase 6: All scenarios pass manual and automated tests.
