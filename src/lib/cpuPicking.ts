// CPU hit-testing over data we already own — the replacement for the sigma fork's GPU pixel-
// readback picking.
//
// ANCESTRY. The linear-scan screen-space distance test is adapted from unstoppable@main
// packages/field/src/camera/picking.ts (`pickNode`: project world -> screen, squared distances,
// no sqrt, fine to ~10k bodies). That module was deliberately CUT in Phase 6 of the sage-port
// ("sigma owns hit-testing"); this file reverses that verdict, because what sigma's hit-testing
// actually does is a synchronous `gl.readPixels` on every wheel tick and every mousemove
// (measured 1.05ms on the flame chart, understated — a sync readback stalls the whole GPU
// pipeline). Two adaptations from the ancestor: per-node DRAWN radii instead of a fixed hit
// slop, and last-hit-wins instead of nearest-wins, because the contract here is parity with
// sigma's picking buffer, where the last-drawn item owns the pixel.
//
// WHAT THE FORK DOES, and what parity means (verified against the fork's packages/sigma/src):
//
// - Every Program.render() draws the scene TWICE — once normally, once with `#define
//   PICKING_MODE` into a picking framebuffer where each item's fragment colour is its ID
//   (program.ts:334-353; ids assigned in sigma.ts process():812/:855). `getNodeAtPosition`
//   (sigma.ts:380) / `getEdgeAtPoint` (:702) then readPixels one pixel (utils/colors.ts:292-309)
//   and map colour -> id through `itemIDsIndex`.
// - NODE hit area: the drawn disc, exactly — the picking fragment shader cuts at
//   `length(diffVector) <= radius` with no antialiasing and NO extra tolerance
//   (node-circle/frag.glsl.ts:18-22). Drawn radius in screen px is `size /
//   zoomToSizeRatioFunction(ratio)` — `scaleSize` (sigma.ts:2428) with the default settings this
//   app uses (zoomToSizeRatioFunction: Math.sqrt, itemSizesReference: "screen" —
//   settings.ts:150/:151). So: radius px = size / sqrt(cameraRatio).
// - EDGE hit area: the drawn band. Vertices sit at ±normal·thickness from the centreline with
//   `pixelsThickness = max(size, minEdgeThickness · sizeRatio)` (edge-clamped/vert.glsl.ts:41,
//   same in edge-rectangle), i.e. screen HALF-width px = max(size / sqrt(ratio),
//   minEdgeThickness), minEdgeThickness default 1.7 (settings.ts:134). The picking fragment
//   fills the whole quad (edge-rectangle/frag.glsl.ts:14-15) — the fork's only slop is that
//   minimum-thickness floor, replicated here.
// - HIDDEN items never reach the picking buffer (rendering/node.ts:44-47 zero their slots;
//   rendering/edge.ts:54-56 skips an edge with a hidden endpoint). Here: `sizeOf` returning <= 0
//   means hidden, and a hidden endpoint takes its edges with it.
// - TIE-BREAK: the picking layers draw with blending ONE/ONE_MINUS_SRC_ALPHA and full alpha, so
//   the LAST-drawn item owns a contested pixel. Draw order is graph iteration order (no zIndex
//   in this app — process() only reorders under settings.zIndex, sigma.ts:801/:835), which for
//   nodes is the bundle's node order and for edges is the CSR order `graph.edges()` returns.
//   Callers must pass ids/edges in that paint order; last hit wins here to match.
//
// KNOWN, ACCEPTED approximation gaps (documented, not silent):
// - The 'arrow' edge type is drawn as a body clamped short of the target plus an arrow head up
//   to 2x wider (edge-arrow-head, widenessToThicknessRatio 2). This test treats the edge as one
//   uniform-width segment from source to target: over the arrow-head region it hits the
//   centreline but not the head's wider flanks. That region hugs the target node, which wins
//   picking precedence anyway in the dispatch layer (node beats edge).
// - Segment ends are round here (distance-to-segment) where the GL quad is square-ended; the
//   difference is a half-disc of half-width radius at each end, normally under the endpoint
//   node's own disc.
// - The fork reads a picking buffer downsized by 2·pixelRatio (sigma.ts:169), quantizing stock
//   hits to ~2 CSS px; this test is exact. Boundary answers can differ by that quantum.
//
// The screen transform is the labelFlex convention (lib/labelFlex.ts ViewportAffine): one
// uniform scale k, a translation, and ySign folding sigma's y flip: sx = x·k + tx,
// sy = y·ySign·k + ty.
//
// ZERO ALLOCATIONS PER QUERY, by construction: both functions read pre-built arrays and
// closures, allocate nothing, and return a string already interned in the inputs (or null).
// Callers keep `positions`, `ids`, `edges` and the `sizeOf` closures across queries and refill
// in place.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import type { ViewportAffine } from '../render/viewTransform.ts'
import { MIN_EDGE_THICKNESS as SETTINGS_MIN_EDGE_THICKNESS, ZOOM_TO_SIZE_RATIO } from '../render/settings.ts'

/** The fork's default zoomToSizeRatioFunction (settings.ts:150) — owned by src/render/settings.ts
 *  now; this is just the convenience alias below its natural home. */
function sizeRatioOf(ratio: number): number {
  return ZOOM_TO_SIZE_RATIO(ratio)
}

/** The fork's default settings.minEdgeThickness (settings.ts:134) — the edge hit slop floor.
 *  Re-exported from src/render/settings.ts so the seam stays authoritative. */
export const MIN_EDGE_THICKNESS = SETTINGS_MIN_EDGE_THICKNESS

export interface PickNodeArgs {
  /** Query position, viewport px (the space sigma's captor events and graphToViewport share). */
  px: number
  py: number
  /** Dense interleaved WORLD positions of the displayed nodes, in paint order. */
  positions: Float32Array
  /** Node ids, same order as `positions`. */
  ids: readonly string[]
  /** Effective DRAWN size (reducer semantics). `<= 0` means hidden: never hit. */
  sizeOf: (id: string) => number
  /** World -> viewport affine, labelFlex convention. */
  affine: ViewportAffine
  /** Camera ratio; drawn radius px = size / sqrt(ratio). */
  ratio: number
}

/**
 * The node under (px, py), by the fork's own rules: screen distance <= drawn radius, hidden
 * excluded, last hit in paint order wins. Null when the position misses every disc.
 */
export function pickNodeAt(args: PickNodeArgs): string | null {
  const { px, py, positions, ids, sizeOf, affine, ratio } = args
  const sizeRatio = sizeRatioOf(ratio)
  const { k, tx, ty, ySign } = affine
  const ky = k * ySign
  let hit: string | null = null
  for (let i = 0; i < ids.length; i++) {
    const size = sizeOf(ids[i])
    if (size <= 0) continue
    const radius = size / sizeRatio
    const dx = positions[2 * i] * k + tx - px
    const dy = positions[2 * i + 1] * ky + ty - py
    if (dx * dx + dy * dy <= radius * radius) hit = ids[i]
  }
  return hit
}

/** One displayed edge, endpoints as indices into the node arrays. Built once per picture. */
export interface PickEdgeSpec {
  /** The sigma edge key (what getEdgeAtPoint returns and enterEdge/leaveEdge carry). */
  key: string
  /** Index of the source node in `ids`/`positions`. */
  source: number
  /** Index of the target node in `ids`/`positions`. */
  target: number
  /** The edge's `size` attribute — its half-width px at camera ratio 1 (fork convention). */
  size: number
}

export interface PickEdgeArgs {
  px: number
  py: number
  /** The same node position array `pickNodeAt` reads. */
  positions: Float32Array
  /** Node ids, same order as `positions` (endpoint hidden test runs through these). */
  ids: readonly string[]
  /** Edges in PAINT order (the graph's CSR edge order). */
  edges: readonly PickEdgeSpec[]
  /** Effective drawn node size; an endpoint at `<= 0` (hidden) removes the edge from picking. */
  sizeOf: (id: string) => number
  affine: ViewportAffine
  ratio: number
  /** Override the fork's minEdgeThickness floor (default MIN_EDGE_THICKNESS). */
  minThickness?: number
}

/**
 * The edge under (px, py): screen distance to the source->target segment within the drawn
 * half-width `max(size / sqrt(ratio), minThickness)`, edges with a hidden endpoint excluded,
 * last hit in paint order wins. Precedence over nodes is NOT decided here — the fork's dispatch
 * layer asks for a node first and only consults edges when that misses; the patch layer keeps
 * that shape. Null when the position misses every edge.
 */
export function pickEdgeAt(args: PickEdgeArgs): string | null {
  const { px, py, positions, ids, edges, sizeOf, affine, ratio } = args
  const minThickness = args.minThickness ?? MIN_EDGE_THICKNESS
  const sizeRatio = sizeRatioOf(ratio)
  const { k, tx, ty, ySign } = affine
  const ky = k * ySign
  let hit: string | null = null
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]
    if (sizeOf(ids[edge.source]) <= 0 || sizeOf(ids[edge.target]) <= 0) continue
    const halfWidth = Math.max(edge.size / sizeRatio, minThickness)
    const x1 = positions[2 * edge.source] * k + tx
    const y1 = positions[2 * edge.source + 1] * ky + ty
    const x2 = positions[2 * edge.target] * k + tx
    const y2 = positions[2 * edge.target + 1] * ky + ty
    // Point-to-segment distance, clamped parameterization; a zero-length edge degenerates to
    // the endpoint distance.
    const ex = x2 - x1
    const ey = y2 - y1
    const lengthSq = ex * ex + ey * ey
    let t = 0
    if (lengthSq > 0) {
      t = ((px - x1) * ex + (py - y1) * ey) / lengthSq
      if (t < 0) t = 0
      else if (t > 1) t = 1
    }
    const dx = x1 + t * ex - px
    const dy = y1 + t * ey - py
    if (dx * dx + dy * dy <= halfWidth * halfWidth) hit = edge.key
  }
  return hit
}
