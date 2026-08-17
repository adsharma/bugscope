# The Sigma-Ectomy — Migration Plan

> **Status: EXECUTED.** Designed 2026-08-16 against `4a8ff42` (570 tests green); executed
> 2026-08-16/17 over commit range `27bf232..HEAD`. All six phases landed as scoped, plus one
> unplanned audit fix pass. Final tree: **830 tests / 54 files**, zero sigma in `package.json`,
> zero `.deps` anywhere, bundle **−148,361 bytes raw / −38,097 gzip (−23.1% / −21.1%)**.
> The as-built architecture is documented in **`docs/render-architecture.md`**, which supersedes
> this plan for anything a future session needs to know; this file is preserved as the design
> record and remains the authority on the Part 2 pinned-gesture table.
>
> Prime directive, honoured: gesture parity was a verbatim port — feel changes stay locked behind
> the excruciating-detail spec (see the standing order). All feel constants live in
> `src/render/settings.ts`.
>
> **Phase ledger**
>
> | Phase | Commit | What landed |
> |---|---|---|
> | scope | `27bf232` | This plan |
> | E1 | `1775f66` | Owned `viewTransform` + the `settings.ts` feel seam |
> | E2 | `972c35a` | `GraphStore` container (sigma renders from ours) |
> | E3 s1 | `468bfe2` | Owned mouse captor + interaction dispatcher + pickCache |
> | E3 s2 | `cc6fbd6` | Owned touch captor + dispatcher touch wiring |
> | E4 s1 | `46c5b16` | Renderer core: glProgram, 3 GLSL programs, displayPipeline, StyleResolver, Camera |
> | audit | `ca3159b` | Ectomy fix pass — audit findings F1–F8 |
> | E4 s2 | `17f0c64` | Overlay + `GraphRenderer` façade |
> | E5 | `b1d721e` | **The cutover** — `GraphRenderer` replaces `Sigma`; all five patches deleted |
> | E6 | *(this commit)* | **The great deletion** — dep, `.deps`, setup/CI stanzas, renames, citations, docs |

## Part 0: Verified ground truth

- Exactly one runtime import site: `src/components/SigmaGraphView.tsx:2` via `src/vendor/sigma-runtime.js` (4 lines: re-exports `Sigma` + `IcebugSigmaGraph`).
- Current bundle: 640,957 bytes. Sigma's compiled ESM footprint ≈ 208KB unminified, **≈90–120KB minified** of the bundle. *(Measured at E6: the real saving was 148,361 bytes raw — sigma plus the `events` polyfill it dragged in, plus everything the ectomy chose not to port.)*
- The fork's node/edge programs are **already instanced** (`program.ts:358-367`). The per-frame ceiling is not draw calls (3 instanced draws after the pick retirement); it is `process()` (`sigma.ts:726-869`): per rendered frame, **per node**: `Object.assign({}, attrs)` + fresh reducer result object + `applyNodeDefaults` + labelGrid insert + a `framedGraphToViewport` allocation, then full buffer refill for every node and edge.
- Also in use beyond the earlier survey: `camera.animatedReset` (fit, `SigmaGraphView.tsx:807`), `captor.isMouseDown` (drag gate `:2094`, pan disarm `:1931`), private `camera.enabled` (`:1875`). `renderer.getCanvases` unused.
- `IcebugSigmaGraph` builds two Apache-Arrow tables in its constructor (`icebug.ts:165-166, 277-299`) that **nothing reads** — not sigma, not the app. Pure per-swap waste; the owned container drops them.

## Part 1: The three big choices — DECIDED

### 1a. Render stack: bespoke raw-WebGL, porting the fork's three GLSL programs verbatim. No three.js.

- **Bundle math is dispositive**: removing sigma = −90–120KB; three.module = +450–600KB minified before troika. Option (a) is a net +400KB regression; (b) is −100KB — and wins startup parse on the Tauri WebKit WebView.
- The entire GL need is instanced discs + instanced edge quads + instanced arrowheads — ~400 lines of GLSL+TS already in-tree: `.deps/sigma.js/packages/sigma/src/rendering/programs/{node-circle,edge-clamped,edge-arrow-head}/`. Port GLSL **verbatim** (strip `#ifdef PICKING_MODE` + `a_id`; node instance stride 5→4 floats). Uniforms `u_matrix/u_sizeRatio/u_correctionRatio/u_minEdgeThickness/u_feather/u_pixelRatio/u_zoomRatio` fed by an owned `getRenderParams` equivalent (`sigma.ts:1573-1588`).
- The field layers' worth is the **discipline** — one mesh/layer, grow-only pools, `begin()/push()/commit()` cursors, zero-alloc scratch, frame data never touching reactivity (`InstancedDiscs.vue:2-16`, `EdgeLines.vue:2-11`, `DemoCanvas.vue:638-670`). That is a calling convention, not three.js code; adopt it as the owned layer API. What three would buy (scene graph, culling, matrix stacks) the field layers themselves disable (`frustumCulled = false`, pixel-space ortho, hand-baked matrices).
- **Arrowhead fidelity clinches verbatim-port**: `EdgeLines` is 1px `LineSegments` — no thickness/arrowheads; under three we'd write instanced thick-quad + arrowhead geometry from scratch anyway. The fork's `edge-clamped` (6-vertex quad clamped short of the target by node radius + head length, `vert.glsl.ts:44-52`) and `edge-arrow-head` (3-vertex triangle, `lengthToThicknessRatio 2.5`, `widenessToThicknessRatio 2`) are pixel-identical by construction.
- Precedent: space-client `Shader.ts` (raw WebGL2, owned); the "raw three, NOT TresJS" doctrine (system decisions.md:321) applied one level further down when the framework itself is the 500KB.
- **Worker offload** (named future goal): raw GL state (2 contexts, 3 programs, N typed arrays) transfers to OffscreenCanvas as a bounded surface; a three scene graph + troika's own worker does not.
- **GL version**: WebGL2, fall back to WebGL1 + `ANGLE_instanced_arrays` exactly like the fork (`program.ts:286-292, 361-366`). Vite targets `safari14`; WebGL2 default-on only since Safari 15 — the fallback is not optional on WKWebView.

### 1b. Labels: owned 2D-canvas overlay with our existing painters. No troika, no SDF, no worker.

- Selection is already ours (`labelFlex.ts` + FlexSet + forceLabel). Sigma's remaining work is ~70 lines of project-cull-callback (`renderLabels` `sigma.ts:1007-1082`, `renderEdgeLabels` `:1090-1154`) — and the callbacks are already our functions (`src/graph/draw.ts`). Port the loop, keep the painting.
- Scale: label budget is tens; canvas-2D text at that count is <0.5ms/frame. Troika = worker SDF shaping engineered for 1,000+ labels, plus three, plus Vite/Tauri worker setup. No.
- **The hover pass simplifies**: the fork paints hover in 2D (our callback draws disc+ring+label) *and* re-draws the node in GL (`renderHighlightedNodes` `sigma.ts:1205-1231`) — redundant pixels since our 2D callback already paints the disc identically (`draw.ts:86-112`). Owned renderer does the whole hover in the 2D overlay; the `hoverNodes` GL context is dropped. Verify no visual delta in E5 QA.
- Layer stack (DOM order, preserving fork z-semantics `sigma.ts:207-213` — edge labels UNDER discs): `gl-edges` → `canvas-edgeLabels` → `gl-nodes` → `canvas-overlay` (labels then hover) → `div-mouse`. **2 GL + 2 canvas contexts** vs the fork's 3 GL + 4 canvas.

### 1c. Migration: strangler behind the existing component interface. No runtime dual-renderer, no branch stage.

- The repo already executed dual-renderer once and deleted it for the sync burden. A runtime toggle doubles every band/transition/drag feature and QA. Rejected.
- Branch-stage cutover proves nothing until the end. Rejected.
- The strangler works because 12 phases built the seam: everything outside `SigmaGraphView.tsx` is renderer-agnostic; inside it sigma is ~14 renderer + 7 camera methods. Grow owned modules *underneath* sigma in dependency order — view math first (parity visible on screen while sigma draws), then the container (sigma renders from OUR container for two phases via the structural `SigmaGraph` interface, `graph.ts:1-49`), then captors/dispatch (sigma's captors killed on the instance; ours drive sigma's camera — gesture parity provable while sigma still renders), then the renderer core (built + tested, unused), one cutover commit, then the deletion. At no commit do two renderers or two captor sets run.

## Part 2: Gesture parity spec — constants PINNED (the standing-order compliance table)

All constants live in `src/render/settings.ts` — the one future seam for feel changes.

| Behaviour | Value | Fork citation |
|---|---|---|
| Wheel notch ratio | 1.7× per event, sign-only (delta magnitude ignored) | `settings.ts:143`; `mouse.ts:328` |
| Wheel delta extraction | `deltaY * -3/360` (else `detail / -9`) | `captor.ts:124-131` |
| Wheel zoom animation | **250ms `quadraticOut`** (NOT the camera default), target = `getViewportZoomedState` (about cursor) | `settings.ts:142`; `mouse.ts:348-357`; `sigma.ts:2164-2186` |
| Same-direction drop window | `zoomDuration/5` = 50ms; direction flag cleared by the animation completion callback (superseded callbacks fire on replacement — `camera.ts:230-238`; rafLoop same-id models this) | `mouse.ts:339-345, 354-356` |
| No-op guard | bounded newRatio === current ⇒ return WITHOUT preventDefault (page scrolls) | `mouse.ts:333-334` |
| Double-click zoom | 2.2×÷, 200ms `quadraticInOut`, about cursor; window `doubleClickTimeout` 300ms | `settings.ts:144-146`; `mouse.ts:117-134, 147-166` |
| Pan | left-button only; `viewportToFramedGraph` delta via `setState`; preventDefault+stopPropagation on move while down | `mouse.ts:168-186, 256-298` |
| Pan inertia | on release while `isMoving`: animate to `pos + 3×(pos−prev)`, 200ms `quadraticOut`; `isMoving` expires after `dragTimeout` 100ms | `mouse.ts:204-214, 263-270`; `settings.ts:138-141` |
| Click-vs-drag | `draggedEvents` per down-move; click suppressed at tolerance **3**; reset deferred — the captor keeps the fork's `setTimeout(0)` verbatim (`mouseCaptor.ts:312`), which is the *more* faithful choice and, unlike a raf one-shot, still fires while the render loop is parked (the input-path timer exemption). The APP-level drag `moved` flag is the one that uses the raf one-shot (`SigmaGraphView.tsx:1943-1953`). | `mouse.ts:136-138, 179, 223-234` |
| mousemove vs mousemovebody | `mousemove` only when target is the container; `mousemovebody` always (document listener) | `mouse.ts:99, 243-253` |
| `sigmaDefaultPrevented` ordering | hover emit BEFORE the flag check; camera pan AFTER | `mouse.ts:246-255` |
| Touch | tap tolerance 10px; doubletap = 2.2×/200ms; 1-finger pan, 2-finger pinch (ratio+angle+position), 2→1 restart, inertia as mouse — verbatim | `touch.ts:95-319`; `settings.ts:147` |
| Camera animate defaults | 150ms `quadraticInOut` (fit uses explicit 400ms) | `cameraTween.ts:59`; `camera.ts:184-187` |
| Camera clamps | min 0.03 / max 12 via `getBoundedRatio`/`validateState` | `camera.ts:114-132` |
| isAnimated invariant | flag drops BEFORE the final `setState` (band demotion depends on it) | `camera.ts:202-204`; `SigmaGraphView.tsx:1886-1892` |

Kept deliberate divergences (documented in code): tween starts next tick (fork runs first step sync — t≈0 no-op); drag-flag clears via zero-duration raf one-shot; `movingTimeout`/`doubleClickTimeout` stay `setTimeout` (input-path, must work while the loop is parked — the render-path timer rule exempts them). WebKit momentum wheel events are treated as notches, same as the fork — parity means do NOT "fix" this.

## Part 3: Owned-module architecture

New `src/render/` + `src/input/` (pure/node-testable except GL classes, which take an injected `gl` for recording-stub tests).

- **`src/render/settings.ts`** (E1): every pinned constant + `stagePadding 30`, `minEdgeThickness 1.7`, `antiAliasingFeather 1`, `zoomToSizeRatio: Math.sqrt`, camera clamps, label fonts. Frozen, typed. THE feel-change seam.
- **`src/render/viewTransform.ts`** (E1): the ONE coordinate authority — absorbs `dragMapping`'s normalization/correctionRatio/graphDimensions transcriptions, ports `matrixFromCamera`/`getMatrixImpact` (`coordinates.ts:34-79, 98-105`), `worldToViewport`/`viewportToWorld` (`sigma.ts:2221-2286`), **`viewportAffine(frame)` closed-form** (angle 0 — replaces the three graphToViewport probes in labels/picking), `getViewportZoomedState` (`sigma.ts:2164-2186`), `scaleSize`. Oracle-tested against the fork transcriptions already in `dragMapping.test.ts`/`labelFlex.test.ts`.
- **`src/graph/graphStore.ts`** (E2): `GraphStore` — same CSR constructor shape as `icebug.ts:10-20`; **retention-by-reference is invariant #1** (`nodeAttributes = nodes.map(n => n.attributes)` — tested `getNodeAttributes(id) === passedObject`); CSR-order edge iteration through `edgeIds` (paint order = pick order); structure-immutable by convention; NO Arrow tables; interim: implements the fork's structural `SigmaGraph` interface + inert emitter stubs (sigma binds 10 graph events; the app triggers none) so sigma itself renders from our container through E4; stubs deleted in E5. Post-ectomy API actually needed: `forEachEdge`, `hasNode`, `nodes/order/size`, `getNodeAttributes`, `extremities`.
- **`src/render/camera.ts`** (E4): `Camera` class — port of `core/camera.ts` state machine minus the rAF chain; `animate()` IS today's `patchedAnimate` (createCameraTween + raf.animate + flag-before-final-setState) moved into the class; `animatedReset` ported; `isAnimated()` reads the tween flag natively. Patches #4/#5 die by becoming the implementation.
- **`src/input/{mouseCaptor,touchCaptor,captorUtils}.ts`** (E3): verbatim ports of `mouse.ts`/`touch.ts`/`captor.ts` free functions; `Sigma` dependency replaced by narrow `CaptorPort { getCamera, viewportToFramedGraph, getViewportZoomedState, getDimensions, getStagePadding }`. `hideEdgesOnMove` branch dropped (never enabled). Node-testable via stubbed EventTarget container.
- **`src/input/interactionDispatcher.ts`** (E3): port of `bindEventHandlers` (`sigma.ts:401-561`) — node>edge>stage precedence, hover state machine (enter/leave node/edge, edge suppressed under node hover, stage enter/leave), moveBody relay. Picking via `src/input/pickCache.ts` (extracted from SigmaGraphView's computePickAt/cachedPickAt/pickBefore, parameterized over `{flexSurface, sizeOf, viewportAffine, edgeList}`). Owns hovered node/edge; fires the highlight-dirty callback.
- **`src/render/glProgram.ts` + `programs/{discs,edgeBody,arrowHead}.ts`** (E4): Program runtime distilled (compile/link, divisors, GROW-ONLY realloc per field-layer discipline, `drawArraysInstanced`/ANGLE fallback); GLSL verbatim, picking stripped.
- **`src/render/displayPipeline.ts`** (E4): `process()`'s replacement — `fillFrame(graph, style, discs, body, head)`, zero alloc/frame: one node pass through `StyleResolver` (today's nodeReducer body extracted as a closure factory — ONE styling authority shared by sigma interim and pipeline final) writing into reusable structs → typed-array instance writes (hidden ⇒ zeroed slots); one CSR edge pass filling both edge programs (hidden endpoint skips); positions written RAW WORLD, normalization folded into `u_matrix` — a bbox ease alone never forces a buffer refill, and **both documented torn-transform windows die permanently**. Color strings via a ported `floatColor` + `Map` cache. Display cache = parallel typed arrays (replaces `nodeDataCache` objects).
- **`src/render/overlay.ts`** (E4): the three canvas passes — label loop (project via worldToViewport, margin cull, call `drawSigmaLabel`; labelGrid NOT ported — selection is upstream), edge-label pass (hovered ∪ forced), hover pass (2D only).
- **`src/render/renderer.ts`** (E4): `GraphRenderer` façade — `setViewFrame(bbox)` (atomic; replaces setCustomBBox), `render()` (sync: resize-check → fillFrame → clear → 3 draws → overlays; replaces refresh), `renderHighlightsOnly()`, `getCamera/getDimensions/getViewFrame/getGraph/setGraph/getMouseCaptor/events/kill`. ResizeObserver + DPR ported from `resize()` (`sigma.ts:1980-2041`, incl. the `allowInvalidContainer` 1px clamp and the 2D-scale-after-resize discipline). **No internal scheduling of any kind** — only the app's frame calls `render()`.

**Ported verbatim (cite line-by-line)**: captors + utils; camera state machine; matrix/normalization; the three GLSL programs + processVisibleItem fill math; interaction dispatch + hover machine; resize/DPR; floatColor. **Rewritten (shape kept)**: Program runtime, display pipeline, overlay loops, container, lifecycle. **Deleted, no successor**: labelGrid/getLabelsToDisplay, zIndex, pick programs/framebuffers, graph-event bindings, hideEdges/LabelsOnMove, settings mutation API, cameraPanBoundaries, compound programs.

## Part 4: Phases (gate: lint + build + test, 570 baseline non-decreasing, + browser QA)

- **E1 — viewTransform** *(1 session)*: settings.ts + viewTransform.ts; labels/picking consume `viewportAffine` closed-form (delete the 3-probe path); dragMapping wraps or re-points; sigma constructed from settings constants. ~25 oracle tests. QA: labels track pan/zoom, picking exact at multiple zooms, drag under cursor incl. zoom-mid-drag. Risk note: closed-form pairs live bbox+camera (the probe path could pair live camera + stale normalization) — strictly more consistent; eyeball a settling run.
- **E2 — GraphStore** *(1 session)*: container per spec; `buildSigmaGraphBundle` constructs it; sigma renders from it (structural interface + inert emitter; satisfy `validateGraph`). ~20 tests (retention invariant, CSR order, union reuseAttrs path, parallel-edge keys). QA: full pass; edge colors unchanged (palette order rides edge iteration).
- **E3 — captors + dispatcher** *(2 sessions)*: session 1 mouse captor + dispatcher + pickCache extraction — kill sigma's captors on the instance (`getMouseCaptor().kill()`), mount ours on the same element driving sigma's camera; re-point every `renderer.on(...)`; delete the now-dead picking patch bodies. Session 2: touch captor + full gesture QA. **~45-test parity harness** (wheel lattice/drop/no-op, click-after-drag tolerance, inertia vs dragTimeout, dblclick window, prevented-ordering, dispatcher precedence + hover sequences). QA: the excruciating list — wheel at rest/mid-animation/reversal, trackpad scroll + pinch, dblclick, pan+flick, all drag classes, blur, fit disarm, band promote/demote at notch rests.
- **E4 — renderer core** *(2 sessions)*: session 1 glProgram + 3 programs + displayPipeline + StyleResolver extraction + Camera class; session 2 overlay + renderer façade + floatColor. ~60 node tests (camera oracle, fill vs hand-computed instance records incl. clamped/arrowhead math, grow-only realloc, color cache, overlay selection; recording-stub gl). No pixels yet; app unchanged.
- **E5 — the cutover** *(1 session, highest risk)*: construct `GraphRenderer`; delete all five patches + renderOwedRef + pick-release block + torn-window commentary + vendor shim; land the swap with the frame's 8-step shape untouched, then delete scaffolding, then full QA (parity screenshots: disc AA, arrowheads at ratio 0.03/1/12, min-thickness, labels light+dark, hover, DPR/monitor-move, resize-while-parked, StrictMode double-mount, flat GL memory across repeated drills). Perf acceptance: frame CPU ≤ old refresh() on a 400-node settling run.
- **E6 — the great deletion** *(1 session)* — **DONE**: dropped the `file:.deps` dep + lockfile; deleted the fork stanzas from `scripts/setup.sh` + `.github/workflows/build.yml` (×3, across two jobs); renamed `SigmaGraphView → GraphView`, `drawSigma* → draw*`, `Sigma*Data → *Data`, CSS `sigma-canvas → graph-canvas`, and the six `SIGMA_*` label colours; re-cited every fork reference to `https://github.com/adsharma/sigma.js @ icebug-arrow-graph (a878d4de)` via a per-file header banner (38 files; `.deps` paths gone from `src/`); rewrote `docs/raf-architecture.md → docs/render-architecture.md`. **Carryovers cleared**: `SIGMA_SETTINGS` shelf-ware, `GraphStore extends EventEmitter` + its inert `on`/`removeListener` stubs + the unused `attributes?: G`. **Unplanned but forced**: removing the dep un-resolved node's `events` module (it was only in the bundle as a sigma transitive dep), so `Camera` and `GraphRenderer` moved onto the owned `TypedEmitter` — `src/` now imports no node builtin at all. Gate PASSED: a fresh copy with no `.deps` ran `setup.sh` (10.2s, no clone) → `npm ci` (2.4s) → build → 830 tests green, producing a **byte-identical bundle hash**.

## Part 5: Risk register (abridged — full mitigations per phase above)

Retention-contract violation (E2 invariant tests) · gesture parity drift — port bug-for-bug incl. the left-button-only `isMouseDown` asymmetry the phantom-drag gate depends on (E3 harness, real trackpad + mouse QA) · label projection/cull fidelity (port with citation; pin `X/Y_LABEL_MARGIN` values during E4) · arrowhead fidelity (verbatim GLSL) · DPR/resize edges (faithful `resize()` port; `matchMedia('(resolution)')` for DPR changes; keep the 1px clamp) · StrictMode double-mount (kill() discipline; construction counter) · Tauri WebKit (force-WebGL1 dev flag to test the ANGLE path; momentum wheel = notches, keep) · perf regression at cutover (profile before/after; dirty-split optimization pre-planned as the second step) · hover visual delta (screenshot compare; re-draw disc twice in 2D if needed).

## Part 6: Migration table

Every touchpoint → replacement + phase: see the per-module specs above; the complete 25-row table lives in the design session record. Headlines: `new Sigma` → `new GraphRenderer` (E5) · nodeReducer → StyleResolver (E4/E5) · refresh → render (E5) · all five instance patches → deleted-by-ownership (E3/E5) · setCustomBBox → setViewFrame atomic (E5) · graphToViewport probes → viewportAffine (E1) · IcebugSigmaGraph → GraphStore (E2) · renderer.on(...) → dispatcher.on(...) (E3) · camera.* → owned Camera (E5) · `.deps` + setup/CI → deleted (E6).

## Part 7: Final architecture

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

Module rule: `input/*` + `render/*` depend on viewTransform + settings + rafLoop and nothing React; `GraphView` is the only composition site.

## Part 8: Upstream honesty

Deleting sigma answers the deferred fork-vs-upstream question as **full divergence**: no fork to rebase, upstream sigma improvements stop being inheritable, and LadybugDB's intended icebug-renderer integration story is foreclosed. Nothing concrete is lost today (the Arrow tables were unread); the loss is the option. The surviving seam if that road reopens: `src/graph/csr.ts` + apache-arrow stay.

## Part 9: The prize list

**All eight claimed, measured at E6** (the full ledger with commentary lives in `docs/render-architecture.md`):

1. All five instance patches died by becoming the implementation. ✅
2. The vendor shim died. ✅
3. `.deps` died — setup.sh/CI lost the monorepo clone+build: **−44.9s** of fresh setup (clone 5.0s + `npm ci` 31.5s + fork build 8.4s) and **−827MB** of disk (740MB of it the fork's own `node_modules`). Fresh `npm run setup` is now **10.2s**, entirely native-library downloads. ✅
4. `process()`'s per-node object churn died → typed-array writes; bbox eases no longer force refills. ✅
5. Picking scaffolding was never ported — no picking programs, framebuffers, textures, or `a_id`. ✅
6. 3 GL + 4 canvas → **2 GL + 2 canvas** (+1 mouse div). ✅
7. Bundle: predicted −90–120KB, **actual −148,361 bytes raw / −38,097 gzip** (640,957 → 492,596 raw; 180,453 → 142,356 gzip; −23.1% / −21.1%). **Beat the estimate.** ✅
8. Both torn-transform windows died permanently. ✅

## Part 10: Cut lines

E3 session 2 (touch) can slip past E5 (must land before E6) · E1's dragMapping consolidation deferrable · displayPipeline color-cache/dirty-split optimizations land-after-profiling · NOT cuttable: E5 QA, E3 parity harness, E2 retention tests, E6 fresh-clone gate. If E5 runs long: ship the swap, defer scaffolding deletion to E6 — the swap is the risk, the deletions are mechanical.
