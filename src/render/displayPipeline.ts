// THE DISPLAY PIPELINE — `process()`'s replacement (docs/sigma-ectomy-plan.md Part 3 + 4, E4
// session 1). Fork source for the contract: `sigma.ts:726-869` (process) with the render-params
// shape at :1573-1588.
//
// WHAT CHANGES vs the fork's process():
//   * ONE node pass through the StyleResolver (the nodeReducer body extracted in styleResolver.ts)
//     writing RAW WORLD positions into both the display cache and the disc instance array.
//     Hidden nodes have their disc slots ZEROED (rendering/node.ts:44-47) so nothing draws.
//   * ONE CSR edge pass filling BOTH edge programs at once (body quad + arrow head) — sigma
//     processed edges per-program (sigma.ts:819-843). An edge with a hidden endpoint is skipped
//     (its slots are zeroed — rendering/edge.ts:54-55).
//   * Positions are RAW WORLD; the bbox normalisation is folded into `u_matrix` via
//     viewTransform.worldMatrixFromFrame. A bbox ease changes only the matrix/correctionRatio
//     uniform — never the buffers — which is what kills "both documented torn-transform windows"
//     permanently (plan Part 3).
//   * `getRenderParams(frame, pixelRatio)` is the owned equivalent of sigma's getRenderParams
//     (sigma.ts:1573-1588): the world matrix from viewTransform, correctionRatio via
//     getMatrixImpact, sizeRatio = 1/scaleSize() = sqrt(ratio) (sigma.ts:1582 + :2428-2434 with
//     this app's "screen" itemSizesReference).
//
// ZERO ALLOC PER FRAME: the display cache and the pipeline scratch structs are grow-only and
// reused; the only per-frame allocations are the grow steps themselves when the graph grows.
//
// THE ALLOCATION HUNT (the hot-path diet, T4). "Zero alloc per frame" was true of the ARRAYS and
// false of everything else: `fillFrame` built a fresh object literal for the resolver's input, one
// for the disc's fill data, and — worse — one per edge ENDPOINT plus one per edge program's fill
// data. At the "thicc" fixture (15k nodes, 43k edges) that is
//
//     2 x 15,000  +  4 x 43,000  =  202,000 short-lived objects PER FRAME,
//
// which is the Minor GC the flame chart shows inside the frame. Every one of them is now a
// long-lived scratch record on the pipeline instance, rewritten in place. Nothing about what gets
// written changed; the objects just stopped being new each time. (`processVisibleItem` reads its
// argument and returns — none of the three programs retains it — which is what makes the scratch
// safe and is stated in each program's own contract.)
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { floatColor } from './colors.ts'
import type { GraphStore } from '../graph/graphStore.ts'
import {
  ANTI_ALIASING_FEATHER,
  EDGE_DEFAULT_COLOR,
  EDGE_DEFAULT_SIZE,
  MIN_EDGE_THICKNESS,
  ZOOM_TO_SIZE_RATIO,
} from './settings.ts'
import { getMatrixImpact, worldMatrixFromFrame, type ViewFrame } from './viewTransform.ts'
import type { RenderParams } from './glProgram.ts'
import type { NodeDiscsProgram } from './programs/discs.ts'
import type { EdgeBodyProgram } from './programs/edgeBody.ts'
import type { ArrowHeadProgram } from './programs/arrowHead.ts'
import type { StyleResolver, ResolvedNodeDisplay, StyleResolverInput } from './styleResolver.ts'

/** The owned getRenderParams equivalent (sigma.ts:1573-1588 + the world matrix from viewTransform).
 *  `pixelRatio` is the current devicePixelRatio (the renderer's resize port). */
export function getRenderParams(frame: ViewFrame, pixelRatio = 1): RenderParams {
  const matrix = worldMatrixFromFrame(frame)
  return {
    matrix,
    zoomRatio: frame.camera.ratio,
    sizeRatio: ZOOM_TO_SIZE_RATIO(frame.camera.ratio), // 1/scaleSize(), sigma.ts:1582
    correctionRatio: getMatrixImpact(matrix, frame.camera, frame.dimensions),
    pixelRatio,
    minEdgeThickness: MIN_EDGE_THICKNESS,
    antiAliasingFeather: ANTI_ALIASING_FEATHER,
  }
}

/** The display cache: parallel grow-only typed arrays in NODE ORDER (the order `forEachNode`
 *  visits and the order the CSR edge sources/targets index). Replaces sigma's `nodeDataCache`
 *  objects (sigma.ts:1341-1353) — the label/hover pass (E4 session 2) reads these. */
export class NodeDisplayCache {
  count = 0
  positions: Float32Array = new Float32Array(0) // interleaved world x,y
  sizes: Float32Array = new Float32Array(0)
  /** The PICK-convention size array: `sizes` with hidden already collapsed to 0 (the same rule
   *  `pickSizeOf` applied — `<= TRANSITION_HIDE_BELOW` becomes 0). Written in the SAME node pass as
   *  `sizes`, from the SAME `r.size` — one computation, two stores, so no two-authority drift —
   *  which is what lets the pick mirror adopt it O(1) instead of re-resolving every node's size
   *  through a second `sizeOf` sweep (the hot-path P1 cut). `sizes` itself keeps its documented
   *  contract (raw resolved size, hidden included — displayPipeline.test.ts "keeps it in the
   *  cache"); this is the hidden-zeroed twin the picking scans read. */
  pickSizes: Float32Array = new Float32Array(0)
  colors: Float32Array = new Float32Array(0) // packed float colors (pre-floatColor'd)
  colorStrings: string[] = []
  labels: string[] = []
  hoverLabels: string[] = []
  nodeTypes: string[] = []
  hiddenFlags: Uint8Array = new Uint8Array(0)
  forceLabels: Uint8Array = new Uint8Array(0)
  newlyExpanded: Uint8Array = new Uint8Array(0)

  /** Grow-only: only a larger count takes effect. */
  ensure(count: number): void {
    if (count <= this.count) return
    this.count = count
    // Rebuild each parallel array at the new length, preserving the prefix.
    this.positions = resizeFloat(this.positions, count * 2)
    this.sizes = resizeFloat(this.sizes, count)
    this.pickSizes = resizeFloat(this.pickSizes, count)
    this.colors = resizeFloat(this.colors, count)
    this.labels = resizeString(this.labels, count)
    this.hoverLabels = resizeString(this.hoverLabels, count)
    this.nodeTypes = resizeString(this.nodeTypes, count)
    this.hiddenFlags = resizeU8(this.hiddenFlags, count)
    this.forceLabels = resizeU8(this.forceLabels, count)
    this.newlyExpanded = resizeU8(this.newlyExpanded, count)
  }
}

function resizeFloat(src: Float32Array, n: number): Float32Array {
  const out = new Float32Array(n)
  out.set(src.subarray(0, Math.min(n, src.length)))
  return out
}
function resizeU8(src: Uint8Array, n: number): Uint8Array {
  const out = new Uint8Array(n)
  out.set(src.subarray(0, Math.min(n, src.length)))
  return out
}
function resizeString(src: string[], n: number): string[] {
  const out = new Array<string>(n)
  for (let i = 0; i < Math.min(n, src.length); i++) out[i] = src[i]
  return out
}

/** The node attribute shape the pipeline reads off each node: world position + type. */
export interface PipelineNodeAttrs {
  [key: string]: unknown
  x: number
  y: number
  nodeType: string
}

/** The edge attribute shape the pipeline reads: colour + thickness. */
export interface PipelineEdgeAttrs {
  [key: string]: unknown
  color: string
  size: number
}

export interface FillFrameSources {
  graph: GraphStore<PipelineNodeAttrs, PipelineEdgeAttrs>
  style: StyleResolver
  discs: NodeDiscsProgram
  body: EdgeBodyProgram
  head: ArrowHeadProgram
}

/** The pipeline. One `fillFrame` per picture; grow-only everywhere; the program counts are left
 *  set to the filled counts so the renderer's `render(params)` draws exactly the visible items.
 *  (Hidden items keep zeroed slots, so a full-instance draw of the buffers is correct.) */
export class DisplayPipeline {
  readonly nodeCache = new NodeDisplayCache()
  nodeCount = 0
  edgeCount = 0
  /** The shared scratch record `resolveInto` writes — one per frame, reused across all nodes. */
  private readonly scratch: ResolvedNodeDisplay = {} as ResolvedNodeDisplay
  /** The resolver's INPUT, likewise reused (it was a fresh literal per node per frame). */
  private readonly inputScratch: StyleResolverInput = { id: '', x: 0, y: 0, nodeType: '' }
  /** The disc program's fill record. */
  private readonly discScratch = { x: 0, y: 0, size: 0, color: '' }
  /** The two edge endpoints and the edge's own fill record — 4 literals per edge, now 3 objects
   *  for the whole application's lifetime. */
  private readonly sourceScratch = { x: 0, y: 0, size: 0 }
  private readonly targetScratch = { x: 0, y: 0, size: 0 }
  private readonly edgeScratch = { color: '', size: 0 }

  fillFrame({ graph, style, discs, body, head }: FillFrameSources): void {
    const n = graph.order
    const e = graph.size
    this.nodeCount = n
    this.edgeCount = e
    discs.ensure(n)
    body.ensure(e)
    head.ensure(e)
    this.nodeCache.ensure(n)

    // ---- NODE PASS (one StyleResolver pass, cached + written to the disc array) ----
    const cache = this.nodeCache
    const input = this.inputScratch
    const fill = this.discScratch
    let ni = 0
    graph.forEachNode(id => {
      const attrs = graph.getNodeAttributes(id)
      input.id = id
      input.x = attrs.x
      input.y = attrs.y
      input.nodeType = attrs.nodeType
      const r = style.resolveInto(input, this.scratch)
      const hidden = r.hidden
      cache.positions[2 * ni] = r.x
      cache.positions[2 * ni + 1] = r.y
      cache.sizes[ni] = r.size
      cache.colors[ni] = floatColor(r.color)
      cache.pickSizes[ni] = hidden ? 0 : r.size
      cache.colorStrings[ni] = r.color
      cache.labels[ni] = r.label
      cache.hoverLabels[ni] = r.hoverLabel
      cache.nodeTypes[ni] = r.nodeType
      cache.hiddenFlags[ni] = hidden ? 1 : 0
      cache.forceLabels[ni] = r.forceLabel ? 1 : 0
      cache.newlyExpanded[ni] = r.isNewlyExpanded ? 1 : 0
      if (hidden) {
        discs.zero(ni)
      } else {
        fill.x = r.x
        fill.y = r.y
        fill.size = r.size
        fill.color = r.color
        discs.processVisibleItem(ni, fill)
      }
      ni += 1
    })

    // ---- EDGE PASS (one CSR pass filling BOTH edge programs) ----
    const source = this.sourceScratch
    const target = this.targetScratch
    const edgeFill = this.edgeScratch
    graph.forEachCsrEdge((position, sourceIndex, targetIndex, _key, attrs) => {
      if (cache.hiddenFlags[sourceIndex] === 1 || cache.hiddenFlags[targetIndex] === 1) {
        body.zero(position)
        head.zero(position)
        return
      }
      edgeFill.color = typeof attrs.color === 'string' ? attrs.color : EDGE_DEFAULT_COLOR
      edgeFill.size = typeof attrs.size === 'number' && attrs.size > 0 ? attrs.size : EDGE_DEFAULT_SIZE
      source.x = cache.positions[2 * sourceIndex]
      source.y = cache.positions[2 * sourceIndex + 1]
      source.size = cache.sizes[sourceIndex]
      target.x = cache.positions[2 * targetIndex]
      target.y = cache.positions[2 * targetIndex + 1]
      target.size = cache.sizes[targetIndex]
      body.processVisibleItem(position, source, target, edgeFill)
      head.processVisibleItem(position, source, target, edgeFill)
    })

    discs.count = n
    body.count = e
    head.count = e
  }
}
