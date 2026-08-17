// The p-driven channels of a zoom BAND, kept out of GraphView so every one of them is
// testable in a node environment (importing the sigma root entry evaluates WebGL2RenderingContext
// at module scope and throws outside a browser).
//
// WHAT A BAND IS. Between two adjacent ladder levels the picture holds BOTH: the coarse discs and
// their fine children coexist in one union graph, and a single presence value p — a pure function
// of the camera zoom (lib/zoomLadder.ts bandProgress) — drives every visual channel per frame.
// Stopping the wheel mid-band HOLDS a half-expanded state; reversing it reverses the morph. There
// is no clock anywhere in this file: p in, channels out, and the same p always produces the same
// picture, which is what makes the crossfade scrubbable.
//
// WHO OWNS WHAT. The kernel simulates the FINE stratum only (lib/forceSeam.ts toBandForceInput) —
// simulating both would have each disc repel its own children. The coarse half is never simulated:
// each disc is DRAWN at the plain mean of its members' TRUE kernel positions, recomputed per frame
// into preallocated scratch (measured 0.0022ms at fixture scale, 0.088ms at 20k nodes — free).
// Each child is drawn on the MARRIAGE lerp `centroid + (true − centroid)·p` — raw p, not a
// second-order ease, so at p = 0 the family is one point (the disc) and at p = 1 the children sit
// exactly on their kernel truth and the band's endpoints reproduce the plateau pictures.
//
// THE TWO-STRATA WEIGHT IDENTITY. Sizes are `coarse = base·(1−p)`, `fine = base·p`: at every p the
// pair of strata carries one whole picture's worth of presence, and at p ∈ {0, 1} the vanished
// side is at size EXACTLY 0 — which is what lets a clean band unmount skip the ghost machinery
// outright (the ghost-source scan drops size-0 nodes). Node colours ride the same p: a child fades
// from its parent's colour to its own; a coarse disc keeps its own (it exits by size). Colour
// strings are recomputed only when the QUANTIZED mix bucket moves (lib/colorMix.ts) — sigma caches
// every colour string it ever sees in an unbounded map, so a per-frame continuous mix would leak
// an entry per frame while ≤17 recomputes cover a whole crossing.
//
// EDGES get their own frame function rather than reusing applyEdgeFrame: that one destroys an
// exiting edge's label one-way, which a REVERSIBLE scrub cannot afford — scrub back and the label
// must come back. Edge labels (and node label candidacy weights, via the flex surface's basisMul)
// are binary by dominance at p = 0.5; the colour is the continuous channel.

import type { GraphNode, NormalizedGraphData, NormalizedGraphLink } from '../types/graph.ts'
import { parseClusterNodeId } from '../graph/clusters.ts'
import { mixHex, quantizeMix } from './colorMix.ts'
import type { MixHexCache } from './colorMix.ts'
import type { MutableEdgeStyle } from './drillTransition.ts'
import type { MutablePosition } from './forceSeam.ts'
import type { TweenTarget } from './sage/field/lod/keyedTween.ts'

/** The altitude span of the band being scrubbed (lib/zoomLadder.ts LadderBand, minus the ladder). */
export interface BandGeometry {
  from: number
  to: number
  enter: number
  top: number
}

/**
 * Everything about a band that does NOT change with p, built once per band mount. The three
 * trailing arrays are per-frame scratch, preallocated here so applyBandFrame allocates nothing.
 */
export interface BandPlan {
  /** Fine stratum ids in KERNEL DENSE ORDER (buildIndex(fineInput).ids — lexical), so index i of
   *  every fine-sized array pairs with slot i of the kernel's interleaved position buffer. */
  fineIds: string[]
  /** Coarse stratum ids in UNION GRAPH ORDER. */
  coarseIds: string[]
  /**
   * MEMBERSHIP AS MAPS (the hot-path diet, T5). `bandWeightOf` and `bandClickTarget` used to answer
   * "which stratum is this id in?" with `coarseIds.includes(id)` / `fineIds.indexOf(id)` — LINEAR
   * SCANS of up to 15,000 strings. `bandWeightOf` runs from the drag's `moveBody` handler, i.e.
   * once per mousemove of every drag, inside the event. These are the same two lists, indexed once
   * when the plan is built (which is the one place allocation is free).
   */
  coarseIndexById: Map<string, number>
  fineIndexById: Map<string, number>
  /** Per fine dense index -> index into coarseIds, or -1 for an orphan (no coarse ancestor on
   *  screen): an orphan is drawn at its true position and weighted like any other fine node. */
  parentIndex: Int32Array
  coarseBaseSize: Float32Array
  fineBaseSize: Float32Array
  fineBaseColor: string[]
  /** The parent's colour, per fine index; '' when it equals the node's own (skip the fade). */
  fineFromColor: string[]
  /** Coarse-sized scratch: centroid accumulators and the divided result, interleaved [x, y]. */
  sums: Float64Array
  counts: Int32Array
  centroids: Float64Array
}

/**
 * Build the plan for one band. `union` is the two-level band graph (coarse nodes first — see
 * graph/clusters.ts buildClusterBandGraph); `fineIds` is the kernel's own dense order for the fine
 * stratum; `ancestorsOf` is the source hierarchy (graph/genealogy.ts), walked most-specific-first
 * so each fine node lands on the nearest coarse ancestor actually in the union.
 */
export function buildBandPlan(args: {
  union: NormalizedGraphData
  coarseLevel: number
  fineIds: readonly string[]
  ancestorsOf: (id: string) => readonly string[]
  getNodeSize: (node: GraphNode) => number
  colorOf: (node: GraphNode) => string
}): BandPlan {
  const { union, coarseLevel, fineIds, ancestorsOf, getNodeSize, colorOf } = args
  const nodesById = new Map<string, GraphNode>()
  const coarseIds: string[] = []
  const coarseIndex = new Map<string, number>()
  for (const node of union.nodes) {
    if (!nodesById.has(node.id)) nodesById.set(node.id, node)
    if (parseClusterNodeId(node.id)?.level === coarseLevel && !coarseIndex.has(node.id)) {
      coarseIndex.set(node.id, coarseIds.length)
      coarseIds.push(node.id)
    }
  }

  const coarseBaseSize = new Float32Array(coarseIds.length)
  for (let j = 0; j < coarseIds.length; j++) {
    const node = nodesById.get(coarseIds[j])
    coarseBaseSize[j] = node ? getNodeSize(node) : 0
  }

  const n = fineIds.length
  const parentIndex = new Int32Array(n)
  const fineBaseSize = new Float32Array(n)
  const fineBaseColor: string[] = new Array<string>(n)
  const fineFromColor: string[] = new Array<string>(n)
  for (let i = 0; i < n; i++) {
    const id = fineIds[i]
    const node = nodesById.get(id)
    fineBaseSize[i] = node ? getNodeSize(node) : 0
    fineBaseColor[i] = node ? colorOf(node) : ''
    parentIndex[i] = -1
    fineFromColor[i] = ''
    for (const ancestor of ancestorsOf(id)) {
      const index = coarseIndex.get(ancestor)
      if (index === undefined) continue
      parentIndex[i] = index
      const parentNode = nodesById.get(ancestor)
      const from = parentNode ? colorOf(parentNode) : ''
      fineFromColor[i] = from === fineBaseColor[i] ? '' : from
      break
    }
  }

  const fineIndexById = new Map<string, number>()
  for (let i = 0; i < fineIds.length; i++) fineIndexById.set(fineIds[i], i)

  return {
    fineIds: [...fineIds],
    coarseIds,
    coarseIndexById: coarseIndex,
    fineIndexById,
    parentIndex,
    coarseBaseSize,
    fineBaseSize,
    fineBaseColor,
    fineFromColor,
    sums: new Float64Array(coarseIds.length * 2),
    counts: new Int32Array(coarseIds.length),
    centroids: new Float64Array(coarseIds.length * 2),
  }
}

/** The per-frame outputs the renderer's reducer consults ahead of its ordinary lookups. */
export interface BandChannels {
  sizeById: Map<string, number>
  colorById: Map<string, string>
  weightById: Map<string, number>
}

/** p, clamped to the unit interval; anything unusable reads as the coarse side. */
function clampP(p: number): number {
  return Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0
}

/**
 * One band frame: positions and every p-driven node channel, in the header's order — accumulate
 * centroids, divide, coarse attrs/sizes, fine marriage attrs/sizes, label weights, and colours
 * only when the quantized bucket moved. Writes straight into the live attribute objects and the
 * channel maps; allocates nothing. Returns the applied `quantizeMix(p)` so the caller can hand it
 * back as `lastColorQ` next frame (pass anything out-of-band, e.g. -1, to force a colour pass).
 */
export function applyBandFrame(args: {
  plan: BandPlan
  /** The kernel's interleaved fine positions, in plan.fineIds dense order. */
  positions: Float32Array
  p: number
  attrsById: Map<string, MutablePosition>
  channels: BandChannels
  /** The flex surface's per-node label-candidacy weights (FlexSet basisMul), surface-indexed. */
  basisMul: Float32Array
  /** Band id -> index into `basisMul`, or negative for a node not on the surface. */
  surfaceIndexOf: (id: string) => number
  lastColorQ: number
  /** The bounded (from, to, bucket) memo — see colorMix.createMixHexCache. */
  mixCache?: MixHexCache
}): number {
  const { plan, positions, attrsById, channels, basisMul, surfaceIndexOf, lastColorQ } = args
  const mixOf = args.mixCache ? args.mixCache.mix : mixHex
  const { fineIds, coarseIds, parentIndex, sums, counts, centroids } = plan
  const p = clampP(args.p)

  // --- centroids: plain mean of each family's TRUE kernel positions -------------------------
  sums.fill(0)
  counts.fill(0)
  for (let i = 0; i < fineIds.length; i++) {
    const j = parentIndex[i]
    if (j < 0) continue
    sums[2 * j] += positions[2 * i]
    sums[2 * j + 1] += positions[2 * i + 1]
    counts[j] += 1
  }
  for (let j = 0; j < coarseIds.length; j++) {
    if (counts[j] > 0) {
      centroids[2 * j] = sums[2 * j] / counts[j]
      centroids[2 * j + 1] = sums[2 * j + 1] / counts[j]
    } else {
      // A disc with no live members has no mean to take; it stays where it is drawn rather than
      // snapping to the origin.
      const attrs = attrsById.get(coarseIds[j])
      if (attrs) {
        centroids[2 * j] = attrs.x
        centroids[2 * j + 1] = attrs.y
      }
    }
  }

  // --- coarse: drawn at the centroid, shrinking by (1 − p) ----------------------------------
  for (let j = 0; j < coarseIds.length; j++) {
    const id = coarseIds[j]
    const attrs = attrsById.get(id)
    if (attrs) {
      attrs.x = centroids[2 * j]
      attrs.y = centroids[2 * j + 1]
    }
    const weight = 1 - p
    channels.sizeById.set(id, plan.coarseBaseSize[j] * weight)
    channels.weightById.set(id, weight)
    const surface = surfaceIndexOf(id)
    if (surface >= 0 && surface < basisMul.length) basisMul[surface] = weight
  }

  // --- fine: the marriage lerp from the family centroid toward the kernel truth, growing by p —
  for (let i = 0; i < fineIds.length; i++) {
    const id = fineIds[i]
    const attrs = attrsById.get(id)
    const j = parentIndex[i]
    const tx = positions[2 * i]
    const ty = positions[2 * i + 1]
    if (attrs) {
      if (j >= 0) {
        attrs.x = centroids[2 * j] + (tx - centroids[2 * j]) * p
        attrs.y = centroids[2 * j + 1] + (ty - centroids[2 * j + 1]) * p
      } else {
        attrs.x = tx
        attrs.y = ty
      }
    }
    channels.sizeById.set(id, plan.fineBaseSize[i] * p)
    channels.weightById.set(id, p)
    const surface = surfaceIndexOf(id)
    if (surface >= 0 && surface < basisMul.length) basisMul[surface] = p
  }

  // --- colours: children fade parent -> own, gated on the quantized bucket ------------------
  const q = quantizeMix(p)
  if (q !== lastColorQ) {
    for (let i = 0; i < fineIds.length; i++) {
      const from = plan.fineFromColor[i]
      if (!from) continue
      channels.colorById.set(fineIds[i], mixOf(from, plan.fineBaseColor[i], p))
    }
  }
  return q
}

/**
 * Append one tween target per COARSE disc, starting at `offset`; returns the new valid length.
 * The companion to drillTransition's fillTweenTargets for the one case where the kernel's ids do
 * not cover the incoming picture: during a band the kernel holds only the fine stratum, and a
 * live node the transition's targets fail to name would read as exiting and be shrunk away. Discs
 * are targeted at their centroid and their p-scaled channel size, so the tween chases exactly
 * what the band is drawing. Recycles target objects the same way fillTweenTargets does.
 */
export function fillBandCoarseTargets(
  targets: TweenTarget[],
  offset: number,
  plan: BandPlan,
  channels: BandChannels,
): number {
  let n = offset
  for (let j = 0; j < plan.coarseIds.length; j++) {
    const id = plan.coarseIds[j]
    let target = targets[n]
    if (!target) {
      target = { key: id, x: 0, y: 0, radius: 1, count: 1 }
      targets[n] = target
    }
    target.key = id
    target.x = plan.centroids[2 * j]
    target.y = plan.centroids[2 * j + 1]
    target.radius = channels.sizeById.get(id) ?? 0
    target.count = 1
    n += 1
  }
  return n
}

/** Which stratum an edge belongs to. A band graph never links across strata, so one endpoint
 *  decides; testing both is the safety net for a malformed union. */
export type BandEdgeSide = 'coarse' | 'fine'

export function bandEdgeSides(
  links: readonly NormalizedGraphLink[],
  isCoarse: (id: string) => boolean,
): BandEdgeSide[] {
  return links.map(link => (isCoarse(link.source) || isCoarse(link.target) ? 'coarse' : 'fine'))
}

/**
 * The edge half of a band frame, written straight into the live edge attribute objects (the graph
 * retains them by reference). Colour is continuous — the coarse stratum fades base -> stage as p
 * rises, the fine stratum stage -> base — and LABELS ARE BINARY BY DOMINANCE, restored from the
 * captured base whenever their side is dominant (coarse iff p < 0.5, fine iff p >= 0.5), with
 * `forceLabel` following the label. Restoration is the whole reason this is not applyEdgeFrame:
 * a scrub crosses 0.5 in both directions, and both sides must survive the trip.
 */
export function applyBandEdgeFrame(
  attrs: readonly MutableEdgeStyle[],
  sides: readonly BandEdgeSide[],
  baseColors: readonly string[],
  baseLabels: readonly string[],
  stageColor: string,
  p: number,
  cache?: MixHexCache,
): void {
  const w = clampP(p)
  const mixOf = cache ? cache.mix : mixHex
  for (let i = 0; i < attrs.length; i++) {
    const attr = attrs[i]
    const base = baseColors[i] ?? attr.color
    const label = baseLabels[i] ?? ''
    const dominant = sides[i] === 'coarse' ? w < 0.5 : w >= 0.5
    attr.color = sides[i] === 'coarse' ? mixOf(base, stageColor, w) : mixOf(stageColor, base, w)
    attr.label = dominant ? label : ''
    attr.forceLabel = dominant && Boolean(label)
  }
}

/** A node's presence weight at p: coarse discs carry 1 − p, fine nodes p, anything else (a ghost
 *  from an interrupted swap) a full 1. Interaction reads this — a drag on a sub-dominant node is
 *  refused and falls through to a camera pan. */
export function bandWeightOf(id: string, plan: BandPlan, p: number): number {
  const w = clampP(p)
  if (plan.coarseIndexById.has(id)) return 1 - w
  if (plan.fineIndexById.has(id)) return w
  return 1
}

/**
 * The midpoint law for clicks: whichever stratum is dominant at p owns the click.
 *   fine, p >= 0.5   -> the node itself
 *   fine, p <  0.5   -> its coarse parent (the disc the eye still reads it as part of); an orphan
 *                       with no parent is swallowed
 *   coarse, p <  0.5 -> the node itself
 *   coarse, p >= 0.5 -> null — a mostly-dissolved disc is a ghost-in-progress, and clicking
 *                       through it must not drill into a thing that is visually leaving
 *   neither          -> the id unchanged (a transition ghost keeps today's behaviour)
 */
export function bandClickTarget(id: string, plan: BandPlan, p: number): string | null {
  const w = clampP(p)
  const fineIndex = plan.fineIndexById.get(id)
  if (fineIndex !== undefined) {
    if (w >= 0.5) return id
    const parent = plan.parentIndex[fineIndex]
    return parent >= 0 ? plan.coarseIds[parent] : null
  }
  if (plan.coarseIndexById.has(id)) return w < 0.5 ? id : null
  return id
}
