// THE THREE 2D-CANVAS PASSES (docs/sigma-ectomy-plan.md Part 1b + Part 3 overlay, E4 session 2).
//
// Fork sources, ported loop-for-loop with the citations inline below:
//   renderLabels             sigma.ts:1007-1082
//   renderEdgeLabels         sigma.ts:1090-1154
//   renderHighlightedNodes   sigma.ts:1157-1231   (the 2D HALF only — see "HOVER IS 2D-ONLY")
//
// WHAT THIS MODULE IS NOT. It does not SELECT which node labels compete — that has been the app's
// own job since long before the ectomy (labelFlex + FlexSet over viewportAffine, run as step 7 of
// the frame in GraphView.runLabelPass), and its verdict reaches here already baked into the
// StyleResolver's per-node `label`/`forceLabel`. The fork's labelGrid/getLabelsToDisplay is
// "deleted, no successor" (plan Part 3). What is left is exactly the project-cull-callback loop.
//
// HOVER IS 2D-ONLY (plan 1b). The fork paints the hovered node twice: once through the 2D
// `drawHover` callback (which for this app is drawNode + drawLabel — the disc, the amber
// halo, the ring, the label) and then AGAIN as a GL disc on a dedicated `hoverNodes` context
// (sigma.ts:1205-1231). The second pass is redundant pixels: our 2D callback already paints the
// same disc at the same place in the same colour. The owned stack drops the `hoverNodes` context
// entirely; this pass is the whole hover.
//
// PAINTERS ARE INJECTED, exactly as sigma took `defaultDrawNodeLabel` / `defaultDrawEdgeLabel` /
// `defaultDrawNodeHover` from its settings. The app's three closures (GraphView.tsx
// :1504-1539) move onto the renderer's options object at E5 unchanged — theme colours keep being
// resolved AT DRAW TIME from the latest props, so a theme flip still never rebuilds the renderer.
//
// PROJECTION. Every pass projects through ONE `viewportAffine(frame)` computed once per pass,
// not through a per-node `worldToViewport` call. They are the same map: viewportAffine is the
// closed form of the fork's graphToViewport chain at angle 0, pinned to it within f32 rounding by
// viewTransform.test.ts ("agrees with the f32 matrix pipeline the old probes ran" / "projects
// arbitrary world points exactly like the fork's own conversion"). The closed form is what makes
// the loop zero-alloc — `worldToViewport` rebuilds a Float32Array matrix and allocates two Points
// PER NODE — and it is also the projection the upstream label COMPETITION already ranks with, so
// selection and painting can no longer disagree about where a node is. A null affine (rotated
// camera, degenerate container) means "no honest projection exists": the pass paints nothing,
// which is the same answer runLabelPass gives (GraphView.tsx:748).
//
// STALE-TAIL HAZARD. The display cache is GROW-ONLY: after a big graph is replaced by a small one
// its `labels`/`colorStrings` arrays still hold the big graph's tail. Every loop here is bounded
// by `min(nodeCount, cache.count)` — the live count the pipeline just filled — and NEVER by an
// array's length. Reading the tail would paint labels for nodes that no longer exist.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import type {
  EdgeLabelData,
  EdgeLabelNodeData,
  LabelData,
} from '../graph/draw.ts'
import type { NodeDisplayCache } from './displayPipeline.ts'
import {
  LABEL_RENDERED_SIZE_THRESHOLD,
  X_LABEL_MARGIN,
  Y_LABEL_MARGIN,
} from './settings.ts'
import { scaleSize, viewportAffine, type ViewFrame } from './viewTransform.ts'

// ---------------------------------------------------------------------------------------------
// Painter contracts — the fork's three draw callbacks, minus the `settings` argument this app
// never read (its closures ignore it and close over React props instead).
// ---------------------------------------------------------------------------------------------

/** :fp settings.ts `defaultDrawNodeLabel` (drawLabel, sigma.ts:1067-1077). */
export type NodeLabelPainter = (context: CanvasRenderingContext2D, data: LabelData) => void

/** :fp settings.ts `defaultDrawNodeHover` (drawHover, sigma.ts:1176-1186). */
export type NodeHoverPainter = (context: CanvasRenderingContext2D, data: LabelData) => void

/** :fp settings.ts `defaultDrawEdgeLabel` (drawLabel, sigma.ts:1125-1150). */
export type EdgeLabelPainter = (
  context: CanvasRenderingContext2D,
  edge: EdgeLabelData,
  source: EdgeLabelNodeData,
  target: EdgeLabelNodeData,
) => void

/** The edge iteration the edge-label pass needs: CSR order, with node-order endpoint indices into
 *  the display cache. `GraphStore.forEachCsrEdge` satisfies it structurally.
 *
 *  The four RANDOM-ACCESS members are what a CANDIDATE-DRIVEN pass needs (see
 *  renderEdgeLabelPass): given a CSR position, everything the callback would have been handed.
 *  Optional so a caller with no candidate list keeps the plain full-scan path (and so the pass's
 *  own tests keep driving it with a bare `forEachCsrEdge` stub); `GraphStore` provides all four. */
export interface OverlayEdgeSource {
  forEachCsrEdge(
    callback: (
      position: number,
      sourceIndex: number,
      targetIndex: number,
      key: string,
      attributes: Record<string, unknown>,
    ) => void,
  ): void
  edgeSourceIndexAt?(position: number): number
  edgeTargetIndexAt?(position: number): number
  edgeKeyAt?(position: number): string
  edgeAttributesAt?(position: number): Record<string, unknown>
}

/** What every pass needs: the frame to project through, and the cache to read display state from. */
export interface OverlayPassBase {
  frame: ViewFrame
  cache: NodeDisplayCache
  /** The count the pipeline just filled. NEVER `cache.labels.length` — see the stale-tail note. */
  nodeCount: number
}

/**
 * THE CANDIDATE LIST a pass may be handed instead of the whole item range — the frame assembly's
 * own output (displayPipeline's `labelCandidates` / `edgeLabelCandidates`), ASCENDING, which is
 * paint order.
 *
 * WHY. Both these passes exist to paint a handful of things, and both used to find that handful by
 * walking every node (15k) and every edge (43k) of the picture, per frame, re-deriving a selection
 * the assembly pass had already made one loop earlier. Handing the list over is the "consume the
 * pass's outputs, do not re-derive them" half of the one-loop frame. Omitting it keeps the full
 * scan, which is what every caller without an assembly (the pass tests) does.
 */
export interface OverlayCandidates {
  candidates?: Int32Array | null
  candidateCount?: number
}

// ---------------------------------------------------------------------------------------------
// Reused scratch records. One per pass kind, module-level: the passes run once per frame each and
// are never re-entered (there is exactly one renderer, and `render()` is synchronous), so a shared
// record costs nothing and keeps the per-frame allocation count at zero.
//
// CONTRACT ON PAINTERS: a painter may READ its argument freely and may copy it (the app's three
// closures spread into a fresh object), but must not RETAIN it — the next node overwrites it.
// ---------------------------------------------------------------------------------------------

const labelScratch: LabelData = { x: 0, y: 0, size: 0, color: '' }
const hoverScratch: LabelData = { x: 0, y: 0, size: 0, color: '' }
const edgeScratch: EdgeLabelData = { size: 0 }
const edgeSourceScratch: EdgeLabelNodeData = { x: 0, y: 0, size: 0 }
const edgeTargetScratch: EdgeLabelNodeData = { x: 0, y: 0, size: 0 }

// ---------------------------------------------------------------------------------------------
// Pass 1 — node labels (:fp sigma.ts:1007-1082)
// ---------------------------------------------------------------------------------------------

export interface LabelPassArgs extends OverlayPassBase, OverlayCandidates {
  draw: NodeLabelPainter
}

/**
 * Paint the node labels onto the OVERLAY canvas, and own that canvas's clear.
 *
 * CLEAR OWNERSHIP. The owned stack has one `canvas-overlay` where the fork had two (`labels` and
 * `hovers`, sigma.ts:210-211) — plan 1b's "2 GL + 2 canvas vs the fork's 3 GL + 4 canvas". The
 * label pass is the FIRST writer of that shared canvas each frame, so it clears; the hover pass
 * composites on top and must never clear. That is the one structural consequence of merging the
 * two canvases, and it is also why `GraphRenderer.renderHighlightsOnly()` re-runs this pass: on a
 * merged canvas you cannot repaint the hover without repainting the labels under it. (The fork's
 * renderLabels does NOT clear — its full render() cleared every canvas up front, sigma.ts:1278.
 * Moving the clear into the pass is what makes the pass self-contained enough to be re-run alone.)
 *
 * @returns how many labels were actually painted (the fork tracked the same set as
 *   `displayedNodeLabels`, sigma.ts:1062 — see renderEdgeLabelPass for why we do not need the set).
 */
export function renderLabelPass(context: CanvasRenderingContext2D, args: LabelPassArgs): number {
  const { frame, cache, draw } = args
  const { width, height } = frame.dimensions

  // CSS px, not backing-store px: the 2D context carries a `scale(dpr, dpr)` (the renderer's
  // resize discipline), so a clearRect in CSS px covers the whole backing store. Same call the
  // fork's clear() makes (sigma.ts:2055).
  context.clearRect(0, 0, width, height)

  const affine = viewportAffine(frame)
  if (!affine) return 0

  const ratio = frame.camera.ratio
  const count = Math.min(args.nodeCount, cache.count)
  // THE CANDIDATES, when the assembly supplied them: exactly the indices this loop would have
  // found by testing `!hidden && label` on all `count` of them (both tests are kept below anyway —
  // they are two array reads, and keeping them is what makes the two paths provably identical).
  const candidates = args.candidates
  const iterations = candidates ? Math.min(args.candidateCount ?? candidates.length, candidates.length) : count
  let drawn = 0

  for (let c = 0; c < iterations; c++) {
    const i = candidates ? candidates[c] : c
    if (i >= count) continue
    // :fp sigma.ts:1031 — a hidden node obviously has no label.
    if (cache.hiddenFlags[i] === 1) continue

    // THE SELECTION, already made. The StyleResolver writes a non-empty `label` exactly for the
    // nodes it resolved as `labelled` (styleResolver.ts:120-132) — expanders, newly-expanded,
    // the focused node, and the flex competition's winners. That set IS the fork's
    // `labelsToDisplay ∪ nodesWithForcedLabels` (sigma.ts:1013-1014), decided upstream.
    const label = cache.labels[i]
    if (!label) continue

    const x = cache.positions[2 * i] * affine.k + affine.tx
    const y = cache.positions[2 * i + 1] * affine.ySign * affine.k + affine.ty

    // :fp sigma.ts:1036 — the DRAWN size, not the stored one.
    const size = scaleSize(cache.sizes[i], ratio)

    // :fp sigma.ts:1039 — "is node big enough?". The app pins the threshold to 0
    // (LABEL_RENDERED_SIZE_THRESHOLD) so every promoted candidate is painted; the branch is
    // ported anyway because the threshold is a settings pin a future session may raise.
    if (cache.forceLabels[i] !== 1 && size < LABEL_RENDERED_SIZE_THRESHOLD) continue

    // :fp sigma.ts:1048-1054 — the margin cull. STRICT comparisons: a label at exactly
    // -X_LABEL_MARGIN or at width + X_LABEL_MARGIN survives, which is the fork's boundary.
    if (
      x < -X_LABEL_MARGIN
      || x > width + X_LABEL_MARGIN
      || y < -Y_LABEL_MARGIN
      || y > height + Y_LABEL_MARGIN
    ) continue

    labelScratch.x = x
    labelScratch.y = y
    labelScratch.size = size
    labelScratch.label = label
    labelScratch.hoverLabel = cache.hoverLabels[i]
    labelScratch.color = cache.colorStrings[i]
    labelScratch.isNewlyExpanded = cache.newlyExpanded[i] === 1
    draw(context, labelScratch)
    drawn += 1
  }

  return drawn
}

// ---------------------------------------------------------------------------------------------
// Pass 2 — edge labels (:fp sigma.ts:1090-1154)
// ---------------------------------------------------------------------------------------------

export interface EdgeLabelPassArgs extends OverlayPassBase, OverlayCandidates {
  graph: OverlayEdgeSource
  /** Node-order index of the hovered node, or -1. (`GraphStore.nodeIndexOf`.) */
  hoveredNodeIndex: number
  draw: EdgeLabelPainter
}

/**
 * Paint the edge labels onto their own canvas (which sits UNDER the node discs — the fork's z
 * order, sigma.ts:207-211 — so a label never covers a node). Clears that canvas every pass, as
 * the fork does (sigma.ts:1096).
 *
 * SELECTION, and the two fork clauses deliberately dropped. The fork's
 * `edgeLabelsToDisplayFromNodes` (core/labels.ts:127-155) selects an edge when ANY of:
 *   (a) an extremity is the hovered node                    — PORTED
 *   (b) an extremity is in `highlightedNodes`               — DROPPED
 *   (c) BOTH extremities have a displayed node label        — DROPPED
 * plus `edgesWithForcedLabels` (sigma.ts:1104)              — PORTED
 *
 * (b) is dead in this app: `highlightedNodes` is populated from a node's `highlighted` display
 * attribute (sigma.ts:1385-1386) and the StyleResolver never emits one, so the set is always empty.
 * (c) cannot change a pixel: every edge this app gives a label to is ALSO given `forceLabel: true`
 * at bundle build (GraphView.tsx:264 `forceLabel: Boolean(edgeLabel)`), so clause (c) can
 * only ever add edges whose label is empty — and `drawEdgeLabel` returns immediately on
 * `!edgeData.label` (draw.ts:125). Dropping (c) is what lets the LABEL pass stop tracking a
 * `displayedNodeLabels` set at all: nothing downstream reads it.
 *
 * The fork's `edgeData.hidden` check (sigma.ts:1117) has no successor either — the owned pipeline
 * has no per-edge hidden flag; an edge is invisible exactly when an endpoint is (displayPipeline
 * zeroes its slots), which is the endpoint test below.
 *
 * @returns how many edges were handed to the painter. NOTE this is not how many were PAINTED:
 *   `drawEdgeLabel` applies its own gate (`alwaysShow || key === hoveredEdgeId`) and its own
 *   proximity skip, exactly as it did under sigma.
 */
export function renderEdgeLabelPass(context: CanvasRenderingContext2D, args: EdgeLabelPassArgs): number {
  const { frame, cache, graph, hoveredNodeIndex, draw } = args
  const { width, height } = frame.dimensions

  context.clearRect(0, 0, width, height)

  const affine = viewportAffine(frame)
  if (!affine) return 0

  const ratio = frame.camera.ratio
  const count = Math.min(args.nodeCount, cache.count)
  let considered = 0

  const visit = (sourceIndex: number, targetIndex: number, key: string, attributes: Record<string, unknown>) => {
    // An endpoint outside the filled range belongs to a stale cache tail — not drawable.
    if (sourceIndex >= count || targetIndex >= count) return
    // :fp sigma.ts:1117 — a hidden extremity hides the label.
    if (cache.hiddenFlags[sourceIndex] === 1 || cache.hiddenFlags[targetIndex] === 1) return

    const forced = attributes.forceLabel === true
    const hoveredAdjacent = hoveredNodeIndex >= 0
      && (sourceIndex === hoveredNodeIndex || targetIndex === hoveredNodeIndex)
    if (!forced && !hoveredAdjacent) return

    const label = attributes.label
    const size = attributes.size

    edgeScratch.key = key
    edgeScratch.label = typeof label === 'string' ? label : undefined
    edgeScratch.forceLabel = forced
    // :fp sigma.ts:1130 — the painter gets the DRAWN thickness.
    edgeScratch.size = scaleSize(typeof size === 'number' ? size : 0, ratio)

    edgeSourceScratch.x = cache.positions[2 * sourceIndex] * affine.k + affine.tx
    edgeSourceScratch.y = cache.positions[2 * sourceIndex + 1] * affine.ySign * affine.k + affine.ty
    edgeSourceScratch.size = scaleSize(cache.sizes[sourceIndex], ratio)

    edgeTargetScratch.x = cache.positions[2 * targetIndex] * affine.k + affine.tx
    edgeTargetScratch.y = cache.positions[2 * targetIndex + 1] * affine.ySign * affine.k + affine.ty
    edgeTargetScratch.size = scaleSize(cache.sizes[targetIndex], ratio)

    draw(context, edgeScratch, edgeSourceScratch, edgeTargetScratch)
    considered += 1
  }

  // THE CANDIDATE PATH. The frame assembly hands over the CSR positions of the `forceLabel` edges
  // whose endpoints it actually drew; everything else this pass would have visited is an edge it
  // rejects (unforced and not hover-adjacent) or one the painter refuses. See the renderer's
  // paintOverlays for the pixel-parity argument that lets the hover-adjacency clause be expressed
  // through the candidate list rather than a 43k-edge re-scan.
  const candidates = args.candidates
  const random = graph.edgeSourceIndexAt && graph.edgeTargetIndexAt && graph.edgeKeyAt && graph.edgeAttributesAt
  if (candidates && random) {
    const iterations = Math.min(args.candidateCount ?? candidates.length, candidates.length)
    for (let c = 0; c < iterations; c++) {
      const position = candidates[c]
      visit(
        graph.edgeSourceIndexAt!(position),
        graph.edgeTargetIndexAt!(position),
        graph.edgeKeyAt!(position),
        graph.edgeAttributesAt!(position),
      )
    }
  } else {
    graph.forEachCsrEdge((_position, sourceIndex, targetIndex, key, attributes) => {
      visit(sourceIndex, targetIndex, key, attributes)
    })
  }

  return considered
}

// ---------------------------------------------------------------------------------------------
// Pass 3 — hover (:fp sigma.ts:1157-1204, the 2D half)
// ---------------------------------------------------------------------------------------------

export interface HoverPassArgs extends OverlayPassBase {
  /** Node-order index of the hovered node, or -1 for none. */
  hoveredIndex: number
  draw: NodeHoverPainter
}

/**
 * Paint the hovered node on top of the labels, on the SAME overlay canvas. Deliberately does NOT
 * clear (renderLabelPass owns that — see its clear-ownership note): clearing here would erase the
 * labels this pass is composited over.
 *
 * The fork culls nothing here — a hovered node is by construction under the cursor, so the
 * margin cull the label pass applies would be pure cost. Only `hidden` gates it (sigma.ts:1197).
 *
 * `label` AND `hoverLabel` are both handed over: the app's hover closure prefers `hoverLabel`
 * and falls back to `label` (GraphView.tsx:1530-1533), which is how a node with no promoted
 * label still gets a name on hover.
 *
 * @returns whether anything was painted.
 */
export function renderHoverPass(context: CanvasRenderingContext2D, args: HoverPassArgs): boolean {
  const { frame, cache, hoveredIndex, draw } = args
  const count = Math.min(args.nodeCount, cache.count)

  if (hoveredIndex < 0 || hoveredIndex >= count) return false
  if (cache.hiddenFlags[hoveredIndex] === 1) return false

  const affine = viewportAffine(frame)
  if (!affine) return false

  hoverScratch.x = cache.positions[2 * hoveredIndex] * affine.k + affine.tx
  hoverScratch.y = cache.positions[2 * hoveredIndex + 1] * affine.ySign * affine.k + affine.ty
  hoverScratch.size = scaleSize(cache.sizes[hoveredIndex], frame.camera.ratio)
  hoverScratch.label = cache.labels[hoveredIndex]
  hoverScratch.hoverLabel = cache.hoverLabels[hoveredIndex]
  hoverScratch.color = cache.colorStrings[hoveredIndex]
  hoverScratch.isNewlyExpanded = cache.newlyExpanded[hoveredIndex] === 1
  draw(context, hoverScratch)
  return true
}
