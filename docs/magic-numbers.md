# Magic-number inventory

A sweep of every numeric literal / named constant in `src/` that shapes layout, design, feel, or
behavior — force/sim, camera/zoom, antigravity physics and geometry, render/style, picking,
animation, frame-loop timing, input, and layout seeding. `src/lib/sage/**` is vendored code:
inventoried, never edited.

Categories:

- **lever-worthy** — a designer would plausibly turn it; no invariant depends on its exact value.
- **contract** — load-bearing for an invariant, a fork-parity pin, a unit-conversion pin, or a
  derived-from-one-authority value. Not a taste.
- **already-levered** — a lever in `src/lib/leverSchema.ts` already owns this value.
- **derived** — computed from another constant/lever; the authority is named.
- **vendored** — lives under `src/lib/sage/**`. Never edited; seam availability noted.
- **dead/suspect** — provably unused or inert.

---

## 1. Antigravity physics (`src/lib/antigravity/well.ts`, `disclosure.ts`)

| Constant | File:Line | Value | Category | Role / invariant |
|---|---|---|---|---|
| `WELL_STIFFNESS_DEFAULT` | well.ts:54 | 1.0 | already-levered | `wellDepth` default |
| `WELL_BARRIER_DEFAULT` | well.ts:56 | 0.35 | already-levered | `escapeBarrier` default |
| `WELL_DAMPING_DEFAULT` | well.ts:57 | 0.25 | already-levered | `escapeDamping` default |
| `WELL_DAMPING_FLOOR` | well.ts:59 | 0.18 | contract | Below this the barrier stops rejecting sub-threshold drives at all (`clampDamping` enforces it unconditionally — `escapeDamping`'s lever range is floored at 0.18 precisely so the slider cannot reach the broken region) |
| `WELL_BARRIER_MIN` | well.ts:61 | 0.05 | derived | Authority for `barrierFloor` lever's default (`DISCLOSURE_DEFAULTS.qbMin`) |
| `WELL_BARRIER_MAX` | well.ts:63 | 0.6 | contract | Hard ceiling `effectiveBarrier` clamps to regardless of any lever combination — the blend's upper invariant |
| `DISCLOSURE_DEFAULTS` (bag) | disclosure.ts:117 | see mode.ts AG | already-levered | The authority object every `AntigravityLevers` physics/wheel default reads from |
| `DISCLOSURE_KICK_EPSILON` | disclosure.ts:134 | 0.01 | contract | Floor below which a kick is treated as none — part of the park guarantee (a kick this small must stop holding `anyLive` true) |
| `DISCLOSURE_RATE_EPSILON` | disclosure.ts:140 | 1e-4 | contract | The park guarantee's rate floor — without it the one-pole drive window decays geometrically and `anyLive` never goes false |
| `DISCLOSURE_MAX_SUBSTEPS` | disclosure.ts:142 | 4 | contract | Bounds worst-case per-frame well-stepping cost; paired with GraphView's 64ms frame clamp (§7) so a long frame is absorbed, not scaled |
| `DISCLOSURE_GESTURE_IDLE_FRAMES` | disclosure.ts:154 | 6 | contract | One clock, three consumers (gesture-origin re-anchor, wheel latch release, `ANTIGRAVITY_ROOM_WINDOW_FRAMES`) — changing it independently of any one consumer changes the meaning of "one gesture" for all three at once |

## 2. Antigravity field / orbit geometry (`field.ts`, `orbit.ts`, `graph.ts`)

| Constant | File:Line | Value | Category | Role / invariant |
|---|---|---|---|---|
| `ANTIGRAVITY_SELF_S` | field.ts:58 | 1 | contract | Defines "collapsed host = 1 unit disk" — the size-channel's whole semantics assume this baseline |
| `ANTIGRAVITY_RADIAL_STRENGTH_DEFAULT` | field.ts:61 | 0.6 | already-levered | `radialStrength` default |
| `ANTIGRAVITY_RING_DEFAULT` | field.ts:62 | 1.4 | already-levered | `ring` default |
| `ORBIT_PAD_DEFAULT` | orbit.ts:39 | 1.4 | already-levered | `ringPad` default |
| `ORBIT_DEPTH_DEFAULT` | orbit.ts:41 | 3 | already-levered | `orbitDepth` default |
| `ORBIT_CAPACITY_DEFAULT` | orbit.ts:43 | 9 | already-levered | `orbitCapacity` default |
| `ORBIT_CAPACITY_CEILING` | orbit.ts:45 | 14 | contract | Clamp ceiling `orbitCapacity`/`buildParentOrbit` enforce regardless of the lever — "past which even perfectly packed slots are too fine to aim at" |
| `ORBIT_CAPACITY_FLOOR` | orbit.ts:47 | 2 | contract | Below 2 a remainder page could never seat a real child *and* a remainder — the `__more__:` chain would stop advancing |
| `MORE_NODE_LABEL` | graph.ts:46 | `'More'` | contract | Id/type-vocabulary string, not a taste |

## 3. Antigravity wiring (`mode.ts`)

| Constant | File:Line | Value | Category | Role / invariant |
|---|---|---|---|---|
| `ANTIGRAVITY_WHEEL_STAGE_SLOP_PX` | mode.ts:53 | 24 | already-levered | `wheelStageSlop` default |
| `ANTIGRAVITY_APPARENT_REF_FRACTION` | mode.ts:63 | 0.5 | already-levered | `apparentRef` default |
| `ANTIGRAVITY_DEFAULT_ZOOM` | mode.ts:142 | 1.1 | already-levered | `zoom` default |
| `ANTIGRAVITY_LAYOUT_PARAMS.alphaDecay` | mode.ts:214 | 0.06 | derived | In-mode *context preset* under the already-levered `alphaDecay` sim key (composition rule in `useLevers.ts`) |
| `ANTIGRAVITY_LAYOUT_PARAMS.charge` | mode.ts:215 | −10 | derived | Context preset under `charge` |
| `ANTIGRAVITY_LAYOUT_PARAMS.collideRadius` | mode.ts:216 | 10 | derived | Context preset under `collideRadius` |
| `ANTIGRAVITY_GESTURE_ALPHA` | mode.ts:220 | 0.5 | contract | Part of the gesture energy lifecycle the schema's own header excludes `alphaTarget` for — a lever writing this slot would fight the wheel every frame |
| `ANTIGRAVITY_GESTURE_ALPHA_TARGET` | mode.ts:222 | 0.3 | contract | Same lifecycle, the decay target |
| `ANTIGRAVITY_ROOM_WINDOW_FRAMES` | mode.ts:550 | = `DISCLOSURE_GESTURE_IDLE_FRAMES` | derived | Same clock as §1's idle-frames constant, by design |

**All 24 `AntigravityLevers` + all 10 `ForceLeverValues` keys are already wired** in
`src/lib/leverSchema.ts` (34 levers total pre-sweep, confirmed against `ANTIGRAVITY_LEVER_DEFAULTS`
and `DEFAULT_PARAMS` byte-for-byte in `leverSchema.test.ts`). No shadow copies found: `App.tsx`'s
`antigravityView`/`antigravityPhysics`/`antigravityBuild` memos read every physics/structural field
from `levers.*` individually (never the whole `levers` object), and `collideRadius` — the one
historically-buggy value (fixed prior to this sweep) — reads `levers.collideRadius`, not the preset.

## 4. Zoom ladder (`src/lib/zoomLadder.ts`) — contract cluster

| Constant | File:Line | Value | Category | Role / invariant |
|---|---|---|---|---|
| `LEAF_LEVEL` | zoomLadder.ts:43 | −1 | contract | Sentinel identity for "no cluster level, real nodes" |
| `WHEEL_NOTCH` | zoomLadder.ts:48 | = `WHEEL_ZOOMING_RATIO` | contract | **One authority, re-exported** — the ladder's whole geometry assumes bands sit on the captor's own notch lattice; an independent literal here drifted once already (audited) |
| `LADDER_FADE` | zoomLadder.ts:51 | = `WHEEL_NOTCH²` | derived | Two-notch-wide band, by design — see header essay |
| `LADDER_FIRST_NOTCH` / `LADDER_LAST_NOTCH` | zoomLadder.ts:54,56 | 1 / 4 | lever-worthy, **not wired** | Shapes how soon/late the ladder starts crossfading. Genuinely a "designer" knob in isolation, but it lives in the **wheel-zoom-geometry** family the standing order (`feedback-wheel-sensitivity-refusal`) covers — `WHEEL_NOTCH` is already the ladder's single reactive input via the HeaderBar control (§12); a second independent knob over the same geometry is gesture-intent design, not exposure. Deliberately deferred. |
| `LADDER_FADE_SHARE` | zoomLadder.ts:63 | 0.75 | contract | Precisely tuned against a documented test fixture ("at 0.5 the crowding clamp eats the widened fade even on the two-band fixture ladder") — moving it is re-deriving a proof, not turning a knob |
| `LADDER_INCLUDE_LEAF` | zoomLadder.ts:66 | true | lever-worthy, **not wired** | Same wheel-zoom-geometry family as above; deferred for the same reason |

## 5. Transitions / camera easing (`drillTransition.ts`, `bboxEase.ts`, `cameraTween.ts`, `swapClass.ts`, `dragState.ts`)

| Constant | File:Line | Value | Category | Role / invariant |
|---|---|---|---|---|
| `TRANSITION_EASE` | drillTransition.ts:64 | 0.18 | contract | Cross-referenced by `colorMix.ts`'s own reasoning ("over a ~22-frame transition [16 mix steps are] finer than one step per frame at the start") — the two constants are calibrated against each other |
| `TRANSITION_EXIT_RADIUS` | drillTransition.ts:69 | 0.4 | contract | Tied to the node-size scale (§8): "smallest real node is 4 … 0.4 is comfortably sub-pixel" |
| `TRANSITION_ADOPT_RADIUS` | drillTransition.ts:78 | 0 | contract | Deliberately 0 to disable the spatial adoption search *exactly* (identity-based adoption replaced it) |
| `TRANSITION_MERGE_RADIUS` | drillTransition.ts:79 | 0 | contract | Same — disables the merge search exactly |
| `TRANSITION_SIZE_EPSILON` | drillTransition.ts:85 | 0.05 | contract | Arrival tolerance for "has every sprite's size landed?" |
| `TRANSITION_HIDE_BELOW` | drillTransition.ts:95 | 0.05 | contract | Tied to sigma's `applyNodeDefaults` size-0-rewrite quirk (a size-0 node silently becomes a visible 2px dot unless hidden first) — this is *the* value the styleResolver's `hidden` test and the picking path's `<= 0` convention both anchor to |
| `TRANSITION_MAX_FRAMES` | drillTransition.ts:101 | 90 | contract | Safety net ("a ghost that somehow never dies would otherwise hold the union graph forever"), not a feel knob — invisible unless something is already broken |
| `BBOX_EASE_DURATION_MS` | bboxEase.ts:44 | 300 | lever-worthy, **not wired** | Pure UI-feel duration for the frame's fit ease; no invariant depends on the exact value (the module's own "budget" comment is a soundness check on 300, not a floor/ceiling). Same shape as the label-flex levers wired in §9 — deferred to keep this pass's diff reviewable, not for a technical reason |
| `INCREMENTAL_ALPHA_MIN` / `_MAX` | swapClass.ts:149-150 | 0.1 / 0.4 | contract-adjacent, **not wired** | One row of a 4-row swap-policy energy table, each row hand-tuned to its swap kind (see `MORPH_*` below) — lever-worthy in principle, but the four values are coupled, not independent, and the visible effect is a structural swap's relax energy rather than something felt during a live gesture |
| `MORPH_BIRTH_ALPHA` | swapClass.ts:153 | 0.3 | contract-adjacent, **not wired** | Same table |
| `MORPH_SURVIVOR_ALPHA` | swapClass.ts:157 | 0.1 | contract-adjacent, **not wired** | Chosen specifically so a pure-survivor morph "must barely stir" a settled picture the user is scrubbing — coupled to the other three rows |
| `DRAG_ALPHA_TARGET` | dragState.ts:48 | 0.3 | contract | Explicitly mirrors d3-force's own drag `alphaTarget(0.3)` convention |
| `CAMERA_ANIMATE_DEFAULTS` | cameraTween.ts:67 | duration/easing from settings.ts | derived | Reads §6's fork-parity pins, no literal of its own |

## 6. Fork-parity pins (`src/render/settings.ts`) — one contract block

The file's own header states the rule: *"Every pinned gesture/feel constant lives here and nowhere
else… each pin cites its file:line [into the removed sigma fork]."* Every export below is a
**contract** value — a transcribed parity pin, not a taste — by the file's own declared purpose.
Listed for completeness; none are wired, and none should be.

| Constant | Line | Value | Constant | Line | Value |
|---|---|---|---|---|---|
| `STAGE_PADDING` | 24 | 30 | `DOUBLE_CLICK_ZOOMING_RATIO` | 156 | 2.2 |
| `MIN_EDGE_THICKNESS` | 28 | 1.7 | `DOUBLE_CLICK_ZOOMING_DURATION_MS` | 160 | 200 |
| `ANTI_ALIASING_FEATHER` | 32 | 1 | `DOUBLE_CLICK_ZOOM_EASING` | 163 | `'quadraticInOut'` |
| `ZOOM_TO_SIZE_RATIO` | 37 | `Math.sqrt` | `DOUBLE_CLICK_TIMEOUT_MS` | 167 | 300 |
| `EDGE_ARROW_LENGTH_TO_THICKNESS_RATIO` | 45 | 2.5 | `INERTIA_RATIO` | 175 | 3 |
| `EDGE_ARROW_WIDENESS_TO_THICKNESS_RATIO` | 49 | 2 | `INERTIA_DURATION_MS` | 179 | 200 |
| `EDGE_ARROW_EXTREMITY` | 53 | `'target'` | `INERTIA_EASING` | 182 | `'quadraticOut'` |
| `EDGE_DEFAULT_SIZE` | 57 | 0.5 | `DRAG_TIMEOUT_MS` | 186 | 100 |
| `EDGE_DEFAULT_COLOR` | 61 | `'#ccc'` | `DRAGGED_EVENTS_TOLERANCE` | 190 | 3 |
| `NODE_DEFAULT_SIZE` | 65 | 2 | `TAP_MOVE_TOLERANCE` | 198 | 10 |
| `NODE_DEFAULT_COLOR` | 69 | `'#999'` | `CAMERA_ANIMATE_DURATION_MS` | 206 | 150 |
| `MIN_CAMERA_RATIO` | 77 | 0.03 | `CAMERA_ANIMATE_EASING` | 209 | `'quadraticInOut'` |
| `MAX_CAMERA_RATIO` | 80 | 12 | `FIT_DURATION_MS` | 214 | 400 |
| `LABEL_FONT` / `EDGE_LABEL_FONT` | 93,99 | `'Arial'` | `WHEEL_ZOOMING_RATIO` | 129 | 1.7 |
| `LABEL_SIZE` | 95 | 14 | `WHEEL_ZOOM_DURATION_MS` | 133 | 250 |
| `LABEL_WEIGHT` | 97 | `'normal'` | `WHEEL_ZOOM_EASING` | 136 | `'quadraticOut'` |
| `EDGE_LABEL_SIZE` | 102 | 11 | `WHEEL_DIRECTION_WINDOW_MS` | 141 | `= /5` |
| `EDGE_LABEL_WEIGHT` | 105 | `'600'` | `WHEEL_DELTA_Y_FACTOR` | 145 | `−3/360` |
| `LABEL_RENDERED_SIZE_THRESHOLD` | 109 | 0 | `WHEEL_DELTA_DETAIL_FACTOR` | 148 | `1/−9` |
| `X_LABEL_MARGIN` | 115 | 150 | | | |
| `Y_LABEL_MARGIN` | 119 | 50 | | | |

No shadow copies found downstream: `camera.ts`, `viewTransform.ts`, `overlay.ts`, `cpuPicking.ts`,
`mouseCaptor.ts`, `touchCaptor.ts` all *import* these rather than re-literal them (verified by grep).

**One dead/suspect exception inside this contract block, verified by grep**: `LABEL_FONT`,
`LABEL_SIZE`, `LABEL_WEIGHT`, `EDGE_LABEL_FONT`, `EDGE_LABEL_SIZE`, `EDGE_LABEL_WEIGHT` are
imported by nothing outside `settings.test.ts` — the Canvas2D overlay that actually draws labels
(`graph/draw.ts` `drawLabel`/`drawEdgeLabel`) hardcodes its own font string
(`` `600 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif` ``,
`fontSize = 13` for nodes / `11` for edges) and never reads any of the six. These pins describe a
sigma-fork label-rendering path (`labelRenderer`/canvas `fillText` on the WebGL layer) this app
superseded with its own overlay; the constants were transcribed as fork parity but the code that
would have consumed them was never built (or was replaced) on this side of the port. `LABEL_SIZE`
(14) in particular does not even numerically match `graph/draw.ts`'s own node-label font size (13)
— they only *look* related. Not deleted (out of this sweep's edit scope for `render/settings.ts`,
and `settings.test.ts` still pins them as fork-parity values), but flagged here rather than left to
look load-bearing.

## 7. Frame loop / GraphView orchestration

| Constant | File:Line | Value | Category | Role / invariant |
|---|---|---|---|---|
| `FORCE_SEED` | GraphView.tsx:214 | 42 | contract | Determinism pin ("the same graph always lands in the same arrangement") |
| `FRAME_MS` | GraphView.tsx:219 | `1000/60` | contract | The well's frame-time unit (well.ts: "a barrier that moved with the frame rate would be a different product on a 120Hz display") |
| `DEFAULT_LINK_DISTANCE` | GraphView.tsx:224 | 30 | derived | Fallback for `layoutParams?.linkDistance`, mirrors `DEFAULT_PARAMS.linkDistance` by value rather than by import — minor duplication, not a live bug (the live lever value always wins when present) |
| `INITIAL_BBOX_PADDING` | GraphView.tsx:239 | 2 | lever-worthy, **not wired** | Headroom the pinned frame starts with. Deferred: touches the frame-freeze contract several antigravity-mode fixes depend on (§calibration-controls memory), higher risk than this pass's actual wiring |
| `GROWTH_BBOX_PADDING` | GraphView.tsx:240 | 1.5 | lever-worthy, **not wired** (same reason); a value ≤ 1 would re-pin every frame instead of a handful of times — an honest lower bound exists (~1.05) but the frame-freeze coupling makes this pass defer it |
| `SETTLED_BBOX_PADDING` | GraphView.tsx:241 | 1 | contract-adjacent, **not wired** | The exact-fit snap; same deferral |
| dt clamp `Math.min(64, dt)` | GraphView.tsx:1289 | 64 | contract | Paired with `DISCLOSURE_MAX_SUBSTEPS` (4 × `FRAME_MS` ≈ 66.7ms) — a long/backgrounded frame is absorbed, not scaled |
| dt fallback | GraphView.tsx:1289 | 16 | contract | "Assume one frame" when `dt <= 0` (first tick after a park) |
| `EXPANDER_NODE_COLOR` (GraphView copy) | GraphView.tsx:204 | `'#f59e0b'` | **duplicated authority** | Independent redefinition of `styleResolver.ts`'s own `EXPANDER_NODE_COLOR` (same value, both live: GraphView's feeds the transition/band `colorOf` channel, styleResolver's feeds the plateau `baseColor`). Not currently diverged, but there is no single source of truth — see §13 residual smells |

## 8. Node sizing and hover-highlight geometry (`App.tsx`, `graph/draw.ts`) — **wired this pass**, see §9

| Constant | File:Line (pre-wire) | Value | Category |
|---|---|---|---|
| plateau leaf floor | App.tsx `getNodeSize` | 4 | **wired** → `nodeSizeMin` (now `render/nodeSizing.ts` `realNodeSize`) |
| plateau leaf degree range | App.tsx `getNodeSize` | 12 | **wired** → `nodeSizeRange` |
| cluster base | App.tsx `getNodeSize` | 5 | **wired** → `clusterSizeBase` (now `clusterNodeSize`) |
| cluster √-multiplier | App.tsx `getNodeSize` | 3 | **wired** → `clusterSizeScale` |
| cluster size cap | App.tsx `getNodeSize` | 34 | **wired** → `clusterSizeCap` |
| hover glow radius offset | `graph/draw.ts` `drawNode` | 7 | **wired** → `highlightGlowRadius` |
| hover ring radius offset | `graph/draw.ts` `drawNode` | 2 | **wired** → `highlightRingOffset` |
| hover ring stroke width | `graph/draw.ts` `drawNode` | 3 | **wired** → `highlightRingWidth` |

`'#f59e0b'` still appears three times (`styleResolver.ts`'s `EXPANDER_NODE_COLOR`, `GraphView.tsx`'s
copy of the same, and `graph/draw.ts`'s hover-ring stroke `HIGHLIGHT_RING_COLOR`), plus the glow
fill `rgba(245, 158, 11, 0.22)` (`HIGHLIGHT_GLOW_COLOR`) — **colour was deliberately left out of this
wiring pass**: the lever schema has no `kind` for a colour picker, and the sweep's mandate is
layout/physics/behavior levers, not a recolor. Only the ring's *geometry* (how far out it sits, how
thick it is) is a lever; its colour stays a named constant. The three-file colour duplication is
still a residual smell, tracked in §13.

## 9. Wired this pass

Three lever groups landed in `src/lib/leverSchema.ts` under a new `'render'` channel (values reach
the frame through a props/ref mirror with no ForceParams merge, no AntigravityView rebuild, no
`buildAntigravityGraph` rebuild — ineligible for `sim`/`physics`/`structural` by the channel doc's own
test, so a fourth channel was added per the wiring rule) and two new panel sections, `'labels'` and
`'style'` (both visible unconditionally — the label competition and the plateau/hover rendering run
in every picture, ladder and antigravity alike, unlike the antigravity/camera sections):

**Label-flex group** (`labelFlex.ts`, section `labels`):

| Lever | Range | Step | Default | Authority |
|---|---|---|---|---|
| `labelBudgetData` | 0–30 | 1 | 5 | former `App.tsx` ternary |
| `labelBudgetSchema` | 0–40 | 1 | 12 | former `App.tsx` ternary |
| `labelBasisDivisor` | 5–200 | 1 | 40 | `LABEL_BASIS_DIVISOR` |
| `labelFadeLo` | 1–100 | 1 | 6 | `LABEL_FADE_LO` |
| `labelFadeHi` | 2–200 | 1 | 18 | `LABEL_FADE_HI` |
| `labelMaxPx` | 20–800 | 10 | 260 | `LABEL_MAX_PX` |
| `labelSticky` | 0–1 | 0.05 | 0.5 | `LABEL_STICKY` |
| `labelCullMargin` | 0–400 | 10 | 60 | `LABEL_CULL_MARGIN` |

**Node-size group** (`render/nodeSizing.ts`, section `style`, extracted from App.tsx's plateau
`getNodeSize`):

| Lever | Range | Step | Default | Authority |
|---|---|---|---|---|
| `nodeSizeMin` | 1–20 | 1 | 4 | `NODE_SIZE_MIN_DEFAULT` |
| `nodeSizeRange` | 0–40 | 1 | 12 | `NODE_SIZE_RANGE_DEFAULT` |
| `clusterSizeBase` | 1–20 | 1 | 5 | `CLUSTER_SIZE_BASE_DEFAULT` |
| `clusterSizeScale` | 0–15 | 0.5 | 3 | `CLUSTER_SIZE_SCALE_DEFAULT` |
| `clusterSizeCap` | 10–80 | 1 | 34 | `CLUSTER_SIZE_CAP_DEFAULT` |

**Highlight-ring group** (`graph/draw.ts`, section `style`, `drawNode`'s hover geometry):

| Lever | Range | Step | Default | Authority |
|---|---|---|---|---|
| `highlightGlowRadius` | 0–30 | 1 | 7 | `HIGHLIGHT_GLOW_RADIUS` |
| `highlightRingOffset` | 0–20 | 1 | 2 | `HIGHLIGHT_RING_OFFSET` |
| `highlightRingWidth` | 0.5–12 | 0.5 | 3 | `HIGHLIGHT_RING_WIDTH` |

`STYLE_LEVER_SCHEMA` concatenates the node-size and highlight-ring groups (both section `style`) so
the panel renders them as one "Style" heading; `Sidebar.tsx` renders three always-visible panels now
— "Force", "Labels", "Style" — alongside the two antigravity-only ones. `drawNode`'s highlight
geometry reaches the canvas the same way `labelBudget` reaches `flex.step`: an optional
`highlightGeometry` prop on `GraphViewProps` (default `DEFAULT_HIGHLIGHT_GEOMETRY`, so an omitted
prop is byte-identical to the old hardcoded call), read once per frame at most from `latestPropsRef`
inside the `drawHover` closure — a hovered node is one node, so this is not a per-node hot path.
`src/graph/draw.test.ts` pins the byte-parity case (no geometry argument reproduces the exact old
`arc`/`stroke` call sequence) alongside the wiring proof (a moved lever reaches every call).

All defaults are byte-identical to the constants they replace (asserted in `leverSchema.test.ts`'s
"mirrors ... for every ... lever" tests, one per group). `isLiveLever` treats `'render'` the same as
`'sim'` (live per input, no rebuild anywhere on the path) — the one departure from "only sim is
live", justified in `leverSchema.ts`'s own comment.

**Total: 34 pre-existing levers (10 force + 24 antigravity/camera) + 16 new this pass (8 labels + 5
node-size + 3 highlight-ring) = 50, confirmed by `ALL_LEVER_SCHEMA.length` in
`leverSchema.test.ts`'s "is exactly the five schemas concatenated".**

## 10. Vendored (`src/lib/sage/**`) — inventory only

| Constant | File:Line | Value | Note |
|---|---|---|---|
| `ALPHA_DECAY_DEFAULT` / `_MIN` / `_TARGET` / `ALPHA_DEFAULT` | force/core/types.ts:153-156 | 0.0228 / 0.001 / 0 / 1 | Seam exists: `params.alphaDecay ?? ALPHA_DECAY_DEFAULT` etc. — already the fallback beneath the already-levered `alphaDecay`/`alphaMin` |
| `STICKY` | field/altitude/flex.ts:65 | 0.7 | Seam exists (`FlexParams.sticky`) and is already overridden by the app (`LABEL_STICKY` → now `labelSticky` lever) |
| `SCALE_EASE` | field/altitude/flex.ts:66 | 0.25 | **Seam exists but unused**: `FlexParams.ease` is read (`p.ease ?? SCALE_EASE`) but `labelFlexParams` never sets it. Would-require-nothing — an available, untaken seam. Not wired this pass (kept the diff to the constants already named by the schema's own docs) |
| `MUL` / `INC` (PCG) | force/core/prng.ts:11-12 | canonical constants | contract — not a taste, a named RNG algorithm's fixed parameters |
| `EPS` / `HALF_FLOOR` | force/core/quadtree.ts:13,15 | 1e-6 | contract — numerical-stability epsilons (`r→0` singularity guard, subdivision floor) |
| span formula `Math.sqrt(count) * 30` | force/core/init.ts:27 | 30 | **vendored, would require a seam**: the Halton lattice's initial spread hardcodes "30 ≈ d3 linkDistance" with no parameter for the actual live `linkDistance` (which is 30, 40, or 150 depending on view/lever). Self-corrects once the sim relaxes; cosmetic only on the first few frames after a fresh load. `initPositions(count, seed, x, y)` has no seam today — adding one means changing the vendored function's signature, out of scope |
| `drillTarget(lens, id, factor = 1.6)` | field/altitude/lens.ts:61 | 1.6 | **dead/suspect**: `lens.ts` has no importer anywhere outside `src/lib/sage/` itself — confirmed by grep. bugscope built its own ladder (`zoomLadder.ts`) instead of using this module |
| `nearestWithin` (radius params) | field/lod/nearest.ts | n/a | **dead/suspect**, same as above — no importer outside `sage/`. (`drillTransition.ts`'s own header already documents this: both search radii it could pass are 0, so the function "survives only as the vendored fallback path") |
| `exitRadius` etc. | field/lod/keyedTween.ts:63 | n/a (param) | contract — the seam `drillTransition.ts` actually drives (`TRANSITION_EXIT_RADIUS` etc., §5) |

## 11. Deliberately-NOT-wired, with reasons (summary)

| Item | Reason |
|---|---|
| `LADDER_FIRST_NOTCH`, `LADDER_LAST_NOTCH`, `LADDER_INCLUDE_LEAF` | Wheel-zoom-geometry family; standing order (`feedback-wheel-sensitivity-refusal`) covers this even though it is not the antigravity wheel |
| `BBOX_EASE_DURATION_MS` | Genuinely lever-worthy, deferred to keep this pass's diff reviewable — same low-risk shape as what *was* wired |
| `INITIAL_BBOX_PADDING`, `GROWTH_BBOX_PADDING`, `SETTLED_BBOX_PADDING` | Lever-worthy but touch the frame-freeze contract several antigravity calibration fixes depend on; higher review cost than this pass's budget |
| `INCREMENTAL_ALPHA_MIN/MAX`, `MORPH_BIRTH_ALPHA`, `MORPH_SURVIVOR_ALPHA` | Coupled 4-row swap-policy table, not independent knobs; low felt-effect during a live gesture |
| `BIRTH_RING_FRACTION` | Lever-worthy, low visibility (only visible in the first frame of a birth), deferred |
| `COLOR_MIX_STEPS` | Sizes a cache array (`MixHexCache`); not a visible taste, an internal quality/perf trade |
| `TARGET_EDGES_PER_CELL`, `MIN_CELLS`, `MAX_CELLS` (edgeGrid) | Picking-index performance tuning; the picking *answer* is unchanged by construction, only speed |
| `WASM_NODE_THRESHOLD` | Has its own dedicated QA override (`globalThis.KERNEL_BACKEND_OVERRIDE`); a slider would fight it |
| `DRAG_ALPHA_TARGET` | Explicitly mirrors d3-force's own drag convention |
| `TRANSITION_MAX_FRAMES`, `TRANSITION_EASE`, `TRANSITION_*_RADIUS`, `TRANSITION_*_EPSILON`, `TRANSITION_HIDE_BELOW` | Contract cluster — see §5 |
| `WHEEL_NOTCH*` family (zoomLadder, captorUtils) | Contract / already adjustable through the HeaderBar's own `WHEEL_NOTCH_OPTIONS` control (not the LeverPanel) — see §12 |
| `NODE_COLOR_PALETTE`, `EDGE_COLOR_PALETTE` (graph/palette.ts) | Design constants, but no lever `kind` exists for a color array — would need a new lever kind, out of scope |
| `EXPANDER_NODE_COLOR`, `HIGHLIGHT_GLOW_COLOR`, `HIGHLIGHT_RING_COLOR` | Same reason — colour, not geometry. The hover ring's *geometry* (radius offsets, stroke width) **is** wired this pass (§8/§9); its colour stays fixed. See §13's duplicated-authority note |
| everything in §6 (`render/settings.ts`) | Contract cluster by the file's own declared purpose |
| everything in §10 (vendored) | Never edited, per the sweep's own scope rule |

## 12. Pre-existing, non-LeverPanel adjustability (context, not a finding)

`src/components/HeaderBar.tsx:159` — `WHEEL_NOTCH_OPTIONS = [1.1, 1.2, 1.4, 1.7, 2.0, 2.5]`, a
bespoke `<select>` that already drives `wheelNotch` end-to-end (the zoom ladder's geometry via
`useZoomGranularity`'s `notch` prop, and the mouse captor's `zoomingRatio` setting). This predates
the lever system, already satisfies DISPLAYED == EFFECTIVE on its own terms, and sits squarely in
the wheel-sensitivity/gesture-intent zone the standing order covers. Left untouched; not migrated
into `leverSchema.ts`.

## 13. Residual smells (not fixed, flagged for a future pass)

1. **The amber accent `#f59e0b` is defined three times with no shared authority**:
   `styleResolver.ts`'s `EXPANDER_NODE_COLOR`, `GraphView.tsx`'s independent copy of the same
   (`nodeDisplayColor`, feeding the transition/band `colorOf` channel), and `graph/draw.ts`'s
   `HIGHLIGHT_RING_COLOR` (the hover ring's stroke — new name this pass, same pre-existing literal).
   All three currently agree. A future styling change to one and not the others would silently
   desync a node's resting color, its transition/band fade color, or its hover ring from the other
   two — the same bug *class* as the `collideRadius` shadow-copy fixed before this sweep, just on a
   color instead of a numeric lever. Not fixed here: the sweep wired the ring's *geometry* (§8/§9)
   but deliberately left color alone (no lever `kind` for it).
2. **`DEFAULT_LINK_DISTANCE` (GraphView.tsx:224) duplicates `DEFAULT_PARAMS.linkDistance` by value**,
   not by import. No live bug (the fallback only fires when `layoutParams.linkDistance` is genuinely
   absent), but a future change to the kernel's own default would silently desync the two.
3. **`src/lib/sage/field/altitude/lens.ts` and `src/lib/sage/field/lod/nearest.ts` are dead code** in
   this app (no importer outside `src/lib/sage/` itself) — confirmed by grep, not deleted (vendored
   scope forbids edits; flagging for whoever next touches the vendoring).
4. **The Halton seed span** (`src/lib/sage/force/core/init.ts:27`) hardcodes `30` instead of reading
   the live `linkDistance` — cosmetic only (self-corrects once the sim relaxes), but worth a seam if
   anyone revisits vendoring.
5. **`FlexParams.ease` seam exists and is unused** (`src/lib/sage/field/altitude/flex.ts:66`,
   `SCALE_EASE = 0.25`) — `labelFlexParams` never sets it. Free to wire later with zero vendored-code
   changes.
