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
// which is the Minor GC the flame chart shows inside the frame. Every one of them became a
// long-lived scratch record on the pipeline instance, rewritten in place; the one-loop assembly
// (see DisplayPipeline's own doc) then removed even those, by handing the programs primitives
// through `writeInstance` instead of a record. What is left per frame is the resolver's single
// output record — and the grow steps, when the graph grows.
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
   *  cache"); this is the hidden-zeroed twin the picking scans read.
   *
   *  KEPT, DELIBERATELY, over teaching `cpuPicking` to take `sizes` + a hidden MASK (the open
   *  question the one-loop audit left). The mask sheds one 4-byte-per-node array — 60KB at the 15k
   *  fixture — and costs:
   *    * one extra array index and a branch per node per pick scan, and TWO per edge (both
   *      endpoints), on scans that run every frame a pointer is tracked; and, the deciding half,
   *    * THREE call sites (pickNodeAt, and each endpoint test in pickEdgeAt) each re-applying the
   *      hidden rule, where `pickSizes` states it ONCE — here, from the same `r.size` the disc slot
   *      is written from. `<= 0 means never hit` then is not a rule a caller can forget; it is what
   *      the array contains. A second copy of a size/visibility rule is the exact drift hazard the
   *      single-size-authority discipline exists to prevent (styleResolver.sizeOf's own note).
   *  The trade, stated plainly: 4 bytes per node in exchange for a pick size with one author. */
  pickSizes: Float32Array = new Float32Array(0)
  /** Packed float colours (pre-floatColor'd), memoized against `colorStrings` — see the class doc's
   *  colour-memo note. The STRING is the authority; this is its cache, and the two are written in
   *  the same step so they cannot describe different colours. */
  colors: Float32Array = new Float32Array(0)
  /** The colour string each `colors` entry was packed from (also what the 2D painters draw with). */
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
  /**
   * THE DENSE POSITION SOURCE — the kernel's interleaved [x0,y0,x1,y1,…] buffer, in the kernel's
   * own (lexical) dense order. Omitted/null means "positions are already on the attribute objects"
   * (the pre-one-loop shape, still what `GraphRenderer.render()` uses outside a frame).
   */
  dense?: Float32Array | null
  /**
   * NODE ORDER -> DENSE SLOT. `slotOf[i]` is the dense slot of the i-th node of `graph.forEachNode`
   * order, or -1 for a node the kernel does not own (a transition GHOST, whose position the tween
   * layer wrote onto its attribute object before this pass ran). A -1 node reads its position OFF
   * ITS ATTRS and is not written back — which is how the "ghost writes land on top of the base
   * position write" contract survives the collapse into one pass: the base write no longer visits
   * the ghost at all, so there is nothing left to overwrite.
   */
  slotOf?: Int32Array | null
}

/**
 * The raw (UNPADDED) world extent of everything the pass just placed — the input the frame's
 * grow-only bbox pin needs. Accumulated INSIDE the node pass, which is what retires the separate
 * `positionsBBox` scan (and the two-scan settled/growth pair: both paddings are arithmetic over
 * this one extent). `count` is how many nodes contributed; 0 means "no honest extent".
 *
 * A REUSED OBJECT, like everything else here: read it, never retain it.
 */
export interface FrameExtent {
  minX: number
  maxX: number
  minY: number
  maxY: number
  count: number
}

/**
 * The pipeline. One `fillFrame` per picture; grow-only everywhere; the program counts are left
 * set to the filled counts so the renderer's `render(params)` draws exactly the visible items.
 * (Hidden items keep zeroed slots, so a full-instance draw of the buffers is correct.)
 *
 * ───────────────────────────────────────────────────────────────────────────────────────────────
 * THE ONE-LOOP FRAME ASSEMBLY. `fillFrame` is now THE per-frame node visit and THE per-frame edge
 * visit — every consumer is fed from these two loops instead of walking the graph again:
 *
 *   * KERNEL POSITIONS IN. `dense`/`slotOf` hand the pass the kernel's interleaved buffer, so the
 *     pass writes `attrs.x/y` itself. `forceSeam.writePositions` — a `Map.get(id)` per node, run
 *     from the frame ahead of this pass — is gone from the steady frame (it survives for the
 *     out-of-frame callers and the swap commit window; see GraphView).
 *   * ATTRS OUT. The attribute objects are still written (they are the app's retained mutation
 *     surface: the swap harvest, the out-of-frame pick fills and the flex fallback all read them).
 *   * THE EXTENT. Accumulated in the same loop (`this.extent`), which retires `positionsBBox`'s
 *     separate scan AND the settled/growth double scan.
 *   * THE LABEL CANDIDATES. `labelCandidates` names the nodes with a paintable label, so the
 *     overlay's label pass no longer walks all n nodes to find the few dozen labelled ones.
 *   * THE EDGE-LABEL CANDIDATES. Same for the `forceLabel` edges, so the overlay's edge-label pass
 *     no longer walks all e edges. (At the "thicc" fixture that second CSR walk cost 3.3ms per
 *     frame to paint nothing.)
 *   * THE PICK MIRROR still adopts `positions`/`pickSizes` by reference after the paint (O(1)) —
 *     unchanged, and the reason `pickSizes` is written HERE, from the same `r.size`.
 *   * THE COLOUR MEMO. `floatColor` lowercases and Map-hashes its argument; it used to run twice
 *     per node and twice per edge per frame (116k calls, ~3ms at "thicc"). Both are now packed once
 *     per item and memoized on STRING IDENTITY against the previous frame's value, so a steady
 *     frame packs nothing at all. The string stays the authority; the number is its cache.
 *
 * WHAT IS STILL VISITED TWICE, deliberately: a BAND frame (lib/bandFrame.applyBandFrame) resolves
 * its own positions and its id-keyed channel maps before this pass, and this pass then reads those
 * positions off the attrs (`slotOf` null). Collapsing that would mean moving the band's channels
 * from `Map<id, number>` to dense node-order arrays and teaching the style authority to take them
 * per index — a real change to the authority's input shape, deliberately not folded in here.
 * ───────────────────────────────────────────────────────────────────────────────────────────────
 */
export class DisplayPipeline {
  readonly nodeCache = new NodeDisplayCache()
  nodeCount = 0
  edgeCount = 0
  /** The raw world extent of this frame's placed nodes (see FrameExtent). Reused. */
  readonly extent: FrameExtent = { minX: 0, maxX: 0, minY: 0, maxY: 0, count: 0 }
  /**
   * Node-order indices of the nodes carrying a paintable label, ascending (= paint order).
   *
   * OWNERSHIP (the F1 discipline, as the arrays gain sharers): these two lists and `extent` are
   * BORROWED, never adopted. The overlay passes read them synchronously inside the same paint and
   * retain nothing; only `positions`/`pickSizes` are aliased across a frame boundary (by the pick
   * mirror, which flags them as adopted so a later fill reallocates instead of writing through).
   * Grow-only, and live only up to their COUNT — the tail beyond it is the previous frame's.
   */
  labelCandidates: Int32Array = new Int32Array(0)
  labelCandidateCount = 0
  /** CSR positions of the `forceLabel` edges whose endpoints are both drawn, ascending. Borrowed on
   *  the same terms as `labelCandidates`. */
  edgeLabelCandidates: Int32Array = new Int32Array(0)
  edgeLabelCandidateCount = 0
  /** The shared scratch record `resolveInto` writes — one per frame, reused across all nodes. */
  private readonly scratch: ResolvedNodeDisplay = {} as ResolvedNodeDisplay
  /** The resolver's INPUT, likewise reused (it was a fresh literal per node per frame). */
  private readonly inputScratch: StyleResolverInput = { id: '', x: 0, y: 0, nodeType: '' }
  /** The packed-colour memo for EDGES, keyed by CSR position: the string the number was packed
   *  from, and the number. (Nodes use the cache's own `colorStrings`/`colors` pair.) */
  private edgeColorStrings: string[] = []
  private edgeColors: Float32Array = new Float32Array(0)

  fillFrame({ graph, style, discs, body, head, dense, slotOf }: FillFrameSources): void {
    const n = graph.order
    const e = graph.size
    this.nodeCount = n
    this.edgeCount = e
    discs.ensure(n)
    body.ensure(e)
    head.ensure(e)
    this.nodeCache.ensure(n)
    if (this.labelCandidates.length < n) this.labelCandidates = new Int32Array(n)
    if (this.edgeLabelCandidates.length < e) this.edgeLabelCandidates = new Int32Array(e)
    if (this.edgeColors.length < e) {
      const grown = new Float32Array(e)
      grown.set(this.edgeColors.subarray(0, Math.min(e, this.edgeColors.length)))
      this.edgeColors = grown
    }

    // ---- THE NODE PASS: positions in, attrs + style + disc + cache + candidates + extent out ----
    const cache = this.nodeCache
    const input = this.inputScratch
    const labels = this.labelCandidates
    const positions = cache.positions
    const sizes = cache.sizes
    const colorStrings = cache.colorStrings
    const colors = cache.colors
    let labelCount = 0
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    let ni = 0
    // `attributes` comes from the iteration itself (GraphStore hands the callback the very object it
    // retains) — the old `graph.getNodeAttributes(id)` was a Map lookup per node for it.
    graph.forEachNode((id, attrs) => {
      let x: number
      let y: number
      const slot = slotOf === null || slotOf === undefined ? -1 : slotOf[ni]
      if (slot >= 0 && dense) {
        x = dense[2 * slot]
        y = dense[2 * slot + 1]
        // THE POSITION WRITE (:fp forceSeam.writePositions, minus the Map lookup): the attribute
        // objects are retained by reference and are the app's mutation surface.
        attrs.x = x
        attrs.y = y
      } else {
        x = attrs.x
        y = attrs.y
      }
      input.id = id
      input.x = x
      input.y = y
      input.nodeType = attrs.nodeType
      const r = style.resolveInto(input, this.scratch)
      const hidden = r.hidden
      const size = r.size
      positions[2 * ni] = x
      positions[2 * ni + 1] = y
      sizes[ni] = size
      cache.pickSizes[ni] = hidden ? 0 : size
      const color = r.color
      if (colorStrings[ni] !== color) {
        colorStrings[ni] = color
        colors[ni] = floatColor(color)
      }
      const label = r.label
      cache.labels[ni] = label
      cache.hoverLabels[ni] = r.hoverLabel
      cache.nodeTypes[ni] = r.nodeType
      cache.hiddenFlags[ni] = hidden ? 1 : 0
      cache.forceLabels[ni] = r.forceLabel ? 1 : 0
      cache.newlyExpanded[ni] = r.isNewlyExpanded ? 1 : 0
      if (hidden) {
        discs.zero(ni)
      } else {
        discs.writeInstance(ni, x, y, size, colors[ni])
        // The overlay's label pass skips hidden nodes and empty labels; deciding it here means it
        // never has to look at the other n − |labels| nodes to find that out.
        if (label !== '') {
          labels[labelCount] = ni
          labelCount += 1
        }
      }
      // The extent covers EVERY placed node, hidden included — the same set the frame's old
      // `displayedBBox` walked (it read every attribute object in the map, drawn or not).
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      ni += 1
    })
    this.labelCandidateCount = labelCount
    const extent = this.extent
    if (ni > 0 && minX <= maxX) {
      extent.minX = minX
      extent.maxX = maxX
      extent.minY = minY
      extent.maxY = maxY
      extent.count = ni
    } else {
      extent.count = 0
    }

    // ---- THE EDGE PASS: both programs from ONE geometry, plus edge-label candidacy ----
    const edgeLabels = this.edgeLabelCandidates
    const edgeColorStrings = this.edgeColorStrings
    const edgeColors = this.edgeColors
    let edgeLabelCount = 0
    graph.forEachCsrEdge((position, sourceIndex, targetIndex, _key, attrs) => {
      if (cache.hiddenFlags[sourceIndex] === 1 || cache.hiddenFlags[targetIndex] === 1) {
        body.zero(position)
        head.zero(position)
        return
      }
      const colorString = typeof attrs.color === 'string' ? attrs.color : EDGE_DEFAULT_COLOR
      if (edgeColorStrings[position] !== colorString) {
        edgeColorStrings[position] = colorString
        edgeColors[position] = floatColor(colorString)
      }
      const thickness = typeof attrs.size === 'number' && attrs.size > 0 ? attrs.size : EDGE_DEFAULT_SIZE
      const x1 = positions[2 * sourceIndex]
      const y1 = positions[2 * sourceIndex + 1]
      const x2 = positions[2 * targetIndex]
      const y2 = positions[2 * targetIndex + 1]
      // ONE normal for both programs (the head negates it at the call site) and one sqrt per edge —
      // :fp edge-clamped/index.ts:70-84, which each program also still computes for itself in its
      // string-colour `processVisibleItem` front door.
      const dx = x2 - x1
      const dy = y2 - y1
      let len = dx * dx + dy * dy
      let n1 = 0
      let n2 = 0
      if (len) {
        len = 1 / Math.sqrt(len)
        n1 = -dy * len * thickness
        n2 = dx * len * thickness
      }
      const radius = sizes[targetIndex] || 1
      const packed = edgeColors[position]
      body.writeInstance(position, x1, y1, x2, y2, n1, n2, radius, packed)
      head.writeInstance(position, x2, y2, -n1, -n2, radius, packed)
      if (attrs.forceLabel === true) {
        edgeLabels[edgeLabelCount] = position
        edgeLabelCount += 1
      }
    })
    this.edgeLabelCandidateCount = edgeLabelCount

    discs.count = n
    body.count = e
    head.count = e
  }
}
