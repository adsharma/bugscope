# RAF Unification — Final Plan

> **Decision: Option A — Hijack Sigma's rAF**
> Our `rafLoop.ts` is the sole driver. Sigma's `scheduleRender()` → no-op. `refresh()` always synchronous.
> Label pass and camera events fold into our single loop.
> 
> **File:** `src/components/SigmaGraphView.tsx` + `.deps/sigma.js/packages/sigma/src/sigma.ts`
> **No changes needed:** `src/lib/rafLoop.ts`, `core/camera.ts`, any other file.

---

## 1. Problem (One Paragraph)

Four `requestAnimationFrame` loops interleave unpredictably:

1. **Our loop** (`rafLoop.ts`) — drives layout tick, position writes, transitions, bbox easing, repaint, label pass
2. **Sigma's `renderFrame`** — `scheduleRender()` debounces `render()` to next rAF, triggered by camera `updated`, `setCustomBBox`, settings changes
3. **Sigma's `renderHighlightedNodesFrame`** — separate rAF for hover highlights
4. **Camera `animate()` rAF chain** — drives 250ms wheel zoom, emits `updated` every frame

This causes: **double-render every frame** (our `frame()` calls `refresh()` sync, then `refresh()` calls `scheduleRender()` for a second deferred render), **three-rAF cascades during wheel zoom**, and unpredictable ordering of label pass vs. normalization rebuild.

**Goal:** ONE rAF callback (`rafLoop.ts` tick → our `frame()`). Every frame: layout tick → position write → transition → bbox easing → `refresh()` (sync) → label pass. Zero deferred renders. Zero double-paints.

---

## 2. The Decision

### What We're Doing

1. **Nullify Sigma's `scheduleRender()`** — make it return `this` immediately, never touching `renderFrame` or `requestAnimationFrame`. It becomes dead code.
2. **Make `scheduleRefresh()` synchronous** — call `this.refresh(opts)` directly instead of `this.refresh({ ...opts, schedule: true })`.
3. **Remove internal callers of `scheduleRender()`/`scheduleRefresh()`** — they all become no-ops.
4. **Remove our label rAF slot** (`labelRafKey`, `labelPass`, `scheduleLabelPass`) — labels run inside `frame()` after `refresh()`, which is already the correct order.
5. **Wire camera events to wake our loop** — `onCameraUpdated` calls `startLoop()` instead of `scheduleLabelPass()`.
6. **Leave hover highlights alone** — `scheduleHighlightedNodesRender()` is lightweight (only renders highlights, not nodes/edges/labels). Accept one frame of redundancy on loop wakeup. Don't touch it.

### What We're NOT Doing

- We're NOT injecting hooks into Sigma's `render()` pipeline
- We're NOT rewriting the camera animation rAF
- We're NOT making `renderHighlightedNodesRender()` a no-op (too much risk, too little payoff)
- We're NOT changing `rafLoop.ts` at all (it's correct as-is)

---

## 3. Sigma Fork Changes

### File: `.deps/sigma.js/packages/sigma/src/sigma.ts`

#### Step 1: Nullify `scheduleRender()` (line ~2134)

Change the entire method to:

```ts
scheduleRender(): this {
  return this;  // no-op. Our unified loop calls refresh() synchronously.
}
```

Keep the method signature for API compatibility, but strip the body. `renderFrame` field (line 179) becomes dead code.

#### Step 2: Make `scheduleRefresh()` synchronous (line ~2152)

Change:
```ts
return this.refresh({ ...opts, schedule: true });
```
to:
```ts
return this.refresh(opts);
```

The `schedule` parameter is now ignored everywhere.

#### Step 3: Remove `scheduleRender()` from camera handlers (line 359)

In `bindCameraHandlers()`, the `camera.updated` handler calls `this.scheduleRender()`. Replace with nothing. The camera event is now handled by our `onCameraUpdated` → `startLoop()`.

#### Step 4: Remove `scheduleRender()` from `setCustomBBox()` (line ~2343)

After setting `this.customBBox`, remove `this.scheduleRender()`. The bbox change is handled by our `frame()` loop.

#### Step 5: Remove `scheduleRefresh()` from settings updates

- `setSetting()` line ~1939: remove `this.scheduleRefresh()`
- `setSettings()` line ~1970: remove `this.scheduleRefresh()`

Settings are set at construction time and rarely mutated.

#### Step 6: Remove `scheduleRefresh()` from window resize handler (line 405)

In `bindEventHandlers()`, the window resize handler calls `this.scheduleRefresh()`. Replace with nothing. Resize is handled by our loop (camera events + `startLoop()`).

#### Step 7: Clean up `renderFrame` in `kill()` (lines 2380-2382)

Remove the `cancelAnimationFrame(this.renderFrame)` call. `renderFrame` is never set anymore. `renderHighlightedNodesFrame` (lines 2385-2387) can stay — we're leaving hover highlights alone.

### Summary of Sigma Changes

| Line | Current Code | New Code |
|------|-------------|----------|
| 179 | `private renderFrame: number \| null = null;` | Dead code (or remove) |
| 359 | `this.scheduleRender();` | *(remove)* |
| 405 | `this.scheduleRefresh();` | *(remove)* |
| 1939 | `this.scheduleRefresh();` | *(remove)* |
| 1970 | `this.scheduleRefresh();` | *(remove)* |
| 2134-2140 | Full `scheduleRender()` implementation | Return `this` only |
| 2152 | `this.refresh({ ...opts, schedule: true })` | `this.refresh(opts)` |
| 2343 | `this.scheduleRender();` | *(remove)* |
| 2380-2382 | `cancelAnimationFrame(this.renderFrame)` | *(remove)* |

**Total Sigma changes: ~10 lines removed/modified, zero new logic.**

---

## 4. Our Code Changes

### File: `src/components/SigmaGraphView.tsx`

#### Step 8: Remove label rAF slot declarations

Remove these three lines (around line 230-234):
- `const labelRafKey = \`${rafKey}:labels\``
- `const labelRafKeyRef = useRef(labelRafKey)`
- `const labelSlot` (the destructured value used in cleanup)

#### Step 9: Remove `labelPass` and `scheduleLabelPass` callbacks

Remove these useCallback blocks:
- `labelPass` (around line 362-367)
- `scheduleLabelPass` (around line 370-373)

#### Step 10: Remove label rAF ref and effect

Remove:
- `scheduleLabelPassRef` ref declaration
- The `useEffect(() => { scheduleLabelPassRef.current = scheduleLabelPass }, [scheduleLabelPass])`
- The `raf.remove(labelSlot)` in the construction effect cleanup

#### Step 11: Replace `scheduleLabelPass()` calls with `startLoop()`

Find all call sites of `scheduleLabelPass()` and `scheduleLabelPassRef.current()`:

- **`onCameraUpdated` handler** (line ~1431): Replace `scheduleLabelPassRef.current()` with `startLoop()`
  ```
  // Before:
  scheduleLabelPassRef.current()
  // After:
  startLoop()
  ```

- **Resize handler** (line ~1443): Replace `scheduleLabelPassRef.current()` with `startLoop()`

- **Style/graph change effect** (line ~1649): Replace `scheduleLabelPass()` with `startLoop()`

#### Step 12: Simplify `onCameraUpdated`

The camera handler currently does:
```ts
scheduleLabelPassRef.current()
const band = bandRef.current
if (band) {
  // compute targetP, possibly startLoop()
}
```

Simplify to:
```ts
// Always wake the loop on camera movement
startLoop()

const band = bandRef.current
if (band) {
  const target = bandProgress(band.geometry.enter, band.geometry.top, altitudeFromCameraRatio(state.ratio))
  if (target !== band.targetP) {
    band.targetP = target
  }
}
```

The `startLoop()` call ensures the loop is running whenever the camera moves (pan or zoom). The band's `targetP` update is unchanged — it still drives the crossfade during band transitions.

Note: we removed the conditional `startLoop()` that was gated on `!loopRunningRef.current`. That check was needed because `scheduleLabelPass` had its own parking gate. Now `startLoop()` is idempotent (rafLoop replaces the callback on re-add), so calling it every time is correct and simpler.

#### Step 13: Update `enterEdge`/`leaveEdge` handlers

Change `renderer.refresh({ schedule: true })` to `renderer.refresh()`. Since `scheduleRender()` is now a no-op, this is functionally the same but makes intent clear.

#### Step 14: Simplify `frame()` parking logic

Current parking (lines ~490-496) does:
```ts
if (parking) {
  parkLoop()
  if (labelsChanged) repaint()
}
```

The `if (labelsChanged) repaint()` is no longer needed. The label pass is part of `frame()` (runs after `repaint()`), so the label set is already painted before we park. Remove the double-repaint:

```ts
if (parking) {
  parkLoop()
}
```

---

## 5. Execution Order

### Phase 1: Nullify Sigma's scheduling (sigma.ts)

**Why first:** This eliminates double-render immediately. Nothing in our code changes yet, so behavioral impact is contained to the double-render being gone.

**Verifiable after:** Open devtools Performance tab, scroll to zoom. Before: two render frames per animation frame. After: one render frame per animation frame.

### Phase 2: Remove label rAF slot (SigmaGraphView.tsx)

**Why second:** Removes dead code. The label pass was already running inside `frame()` after `refresh()` — removing the parallel label rAF simplifies the component.

**Verifiable after:** Labels should look identical. The parked case now runs a full frame instead of a label-only pass, but the difference is invisible (full frame = label pass + repaint, which is what we already do when not parked).

### Phase 3: Wire camera events to drive the loop (SigmaGraphView.tsx)

**Why third:** Makes camera events actually trigger renders again (they were only scheduling label passes, not waking the main loop).

**Verifiable after:** Pan/zoom while the graph is settled — the loop should wake and render. Labels should update during pan.

### Phase 4: Verify & test

- Wheel zoom (250ms): should be smooth, single render per frame
- Hover: highlights still appear (via Sigma's untouched `scheduleHighlightedNodesRender()`)
- Parking: loop stops when settled, wakes on any interaction
- Transitions: ghosts animate smoothly, no visual artifacts
- Graph swaps: warm-seeded layout starts from right position

---

## 6. Risk Assessment

### No Risk

- **Double-render eliminated:** Step 1 removes the second render. Period.
- **Label pass correctness preserved:** It runs after `refresh()` in `frame()` — `process()` rebuilds normalization, then `runLabelPass()` probes `graphToViewport` with consistent state. No change.
- **Parking semantics preserved:** When the sim settles, we `parkLoop()` (remove rAF registration). Camera events wake it. Only the wakeup path changed (now `startLoop()` instead of `scheduleLabelPass()`), and the result is the same: the loop runs one frame.

### Low Risk

- **Hover highlight redundancy:** `scheduleHighlightedNodesRender()` still fires independently. On the first frame our loop wakes up, highlights render twice (once from the highlight rAF, once from our `refresh()` → `render()` → `renderHighlightedNodes()`). Acceptable: one extra paint per wakeup, highlights are lightweight (no nodes, no edges, no labels).

- **Window resize flooding:** Rapid resizes fire `startLoop()` repeatedly, but `rafLoop` replaces the callback on re-add, so only one fires per frame. No extra renders.

### No Mitigation Needed

- **Camera animation rAF:** It still fires every ~16ms for 250ms on wheel zoom, but it only does math + `setState()` + event emit. No rendering. Our loop handles all rendering. The camera rAF is cheap and correct.

- **`schedule: true` on `refresh()` calls:** After our changes, `schedule: true` is effectively `schedule: false` (since `scheduleRender()` is a no-op). No behavioral change, no risk.

---

## 7. What Changes Summary

| Component | File | Changes | Lines |
|-----------|------|---------|-------|
| Sigma scheduling | `sigma.ts` | `scheduleRender()` → no-op, `scheduleRefresh()` → sync, remove 6 internal callers | ~10 |
| Our label rAF | `SigmaGraphView.tsx` | Remove `labelRafKey`, `labelPass`, `scheduleLabelPass`, `scheduleLabelPassRef` | ~20 |
| Our camera handler | `SigmaGraphView.tsx` | `scheduleLabelPass()` → `startLoop()`, simplify `onCameraUpdated` | ~10 |
| Our frame parking | `SigmaGraphView.tsx` | Remove `if (labelsChanged) repaint()` | ~3 |
| **Total** | | | **~43 lines changed, zero new logic** |

---

## 8. Final Architecture (After)

```
┌──────────────────────────────────────────────────────────────────────┐
│                    ONE rAF LOOP (rafLoop.ts)                         │
│                                                                      │
│  frame() callback (one rAF key per view):                            │
│    1. layout.tick()          ← advance force simulation              │
│    2. writePositions()     ← kernel → attribute objects              │
│    3. stepTransition()     ← ghosts, band frames, bbox easing        │
│    4. repaint()            ← renderer.refresh() (SYNC, ONE render)   │
│    5. runLabelPass()       ← flex competition + forceLabel           │
│    6. park if atRest       ← raf.remove() → zero work when idle      │
│                                                                      │
│  Camera events (wheel zoom, pan):                                    │
│    → startLoop() (idempotent, replaces callback)                     │
│    → camera.animate() rAF still fires but only updates state         │
│                                                                      │
│  Hover highlights:                                                   │
│    → scheduleHighlightedNodesRender() LEFT AS-IS (lightweight)       │
│    → One frame of redundancy on wakeup, then self-corrects           │
│                                                                      │
│  No deferred renders. No double-paints. No interleaving.             │
└──────────────────────────────────────────────────────────────────────┘
```
