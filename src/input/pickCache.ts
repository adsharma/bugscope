// The CPU-picking cache + suspension discipline + generation bump, extracted (verbatim behaviour)
// from SigmaGraphView's mount effect (~:1692-1763) into a reusable, node-testable module.
//
// E3 module rule: input/* depends on viewTransform + settings + rafLoop and nothing React/DOM.
// This module is purely arithmetic over the injected flex surface + frame + graph.
//
// IT STAYS THE ALGEBRA'S CACHE, NOT THE ALGEBRA. The actual hit tests (pickNodeAt/pickEdgeAt in
// lib/cpuPicking.ts) are untouched — that is the "picking ALGEBRA that stays". This class owns
// only: the once-per-generation cache entry, the freshness window (current-or-previous
// generation), the one-`bump()`-per-frame generation clock, the grow-only positions scratch, the
// per-graph edge list, and the commit-window hasNode guard. Every one of those lines moved here
// from SigmaGraphView without changing what it computes.
//
// The `pick-behind-previous-frame` semantics the app relies on come from the freshness window:
// a query whose cache entry was computed under THIS frame generation OR THE PREVIOUS one
// (`gen - cache.gen <= 1`) and within `epsilon` px of the cached pointer position answers from
// the cache (O(1)); anything else recomputes on demand. The dispatcher's debug-and-unknown hover
// logic therefore answers ≤1 frame stale under a moving picture — the same contract the app's
// record-and-wake frame lived under.

import { pickNodeAt, pickEdgeAt } from '../lib/cpuPicking.ts'
import type { PickEdgeSpec } from '../lib/cpuPicking.ts'
import { viewportAffine } from '../render/viewTransform.ts'
import type { ViewFrame } from '../render/viewTransform.ts'

// ---------------------------------------------------------------------------------------------
// Types parameterizing the cache
// ---------------------------------------------------------------------------------------------

/** The displayed node surface in paint order (the flex surface; the displayed set during a
 *  transition, ghosts included — ghosts are drawn, so ghosts are pickable). */
export interface FlexSurfaceLike {
  ids: string[]
  attrsById: Map<string, { x: number; y: number }>
}

/** The graph whose paint order (CSR edge order) defines last-hit-wins, plus the commit-window
 *  hasNode guard. Structurally satisfied by GraphStore. */
export interface PickCacheGraph {
  forEachEdge(cb: (edge: string, attrs: { size?: unknown }, source: string, target: string) => void): void
  hasNode(id: string): boolean
}

export interface PickCacheArgs {
  /** The current displayed node surface (null when none exists / empty). */
  getSurface: () => FlexSurfaceLike | null
  /** Effective DRAWN size; <= 0 means hidden (unhittable) — via the reducer's exact resolution. */
  sizeOf: (id: string) => number
  /** One consistent frame (bbox + camera + dimensions + padding), or null when unbuildable. */
  getFrame: () => ViewFrame | null
  /** The live graph the renderer is showing (its CSR order plus the hasNode guard). */
  getGraph: () => PickCacheGraph
  /** Cache-serve epsilon in px (default 1 — PICK_EPSILON_PX). */
  epsilon?: number
}

interface PickCacheEntry {
  gen: number
  px: number
  py: number
  node: string | null
  edge: string | null
}

/**
 * The extraction unit from SigmaGraphView: a `bump()` per frame, `nodeAt/edgeAt` for the
 * dispatcher's hover + interaction listeners, and `precompute` for the app's once-per-frame
 * `raf.before` pick hook.
 */
export class PickCache {
  private readonly args: PickCacheArgs
  private gen = 0
  private cache: PickCacheEntry | null = null
  private pickPositions = new Float32Array(0)
  private pickEdges: { graph: unknown; edges: PickEdgeSpec[] } | null = null

  constructor(args: PickCacheArgs) {
    this.args = args
  }

  /** Bumped once at the top of every frame. While parked it is frozen — which keeps the cache
   *  valid indefinitely, exactly as long as the picture cannot change. */
  bump(): void {
    this.gen += 1
  }

  /**
   * Drop the held answer outright — for the one event the generation clock cannot express: the
   * DISPLAYED SURFACE being re-aimed at a different node set (SigmaGraphView.setFlexSurface). A
   * generation bump means "the picture may have moved"; this means "the cached id may not even
   * exist any more", and it is the only correct response to a surface swap.
   *
   * (Before E5 the component expressed this by nulling its `pickCacheRef` — which dropped the
   * whole CACHE OBJECT, so the per-frame `bump()` stopped happening after the first graph swap
   * and every later entry then read as permanently fresh. The instance now survives; only its
   * answer is discarded.)
   */
  invalidate(): void {
    this.cache = null
  }

  nodeAt(x: number, y: number): string | null {
    return this.cachedPickAt(x, y).node
  }

  edgeAt(x: number, y: number): string | null {
    return this.cachedPickAt(x, y).edge
  }

  /** Force a full compute for a position (the app's `raf.before` precompute runs BEFORE this
   *  frame's bump, so its entry reads as one generation old for the queries arriving between
   *  this frame and the next — inside the freshness window by construction). */
  precompute(x: number, y: number): void {
    this.computePickAt(x, y)
  }

  // --- internals (extracted verbatim from the in-tree computePickAt/cachedPickAt) ---

  private cachedPickAt(px: number, py: number): PickCacheEntry {
    const cache = this.cache
    const eps = this.args.epsilon ?? 1
    if (
      cache
      && this.gen - cache.gen <= 1
      && Math.abs(px - cache.px) <= eps
      && Math.abs(py - cache.py) <= eps
    ) return cache
    return this.computePickAt(px, py)
  }

  private computePickAt(px: number, py: number): PickCacheEntry {
    const cache: PickCacheEntry = { gen: this.gen, px, py, node: null, edge: null }
    this.cache = cache
    const surface = this.args.getSurface()
    if (!surface || surface.ids.length === 0) return cache
    const frame = this.args.getFrame()
    if (!frame) return cache
    const affine = viewportAffine(frame)
    if (!affine) return cache
    const ids = surface.ids
    if (this.pickPositions.length < ids.length * 2) this.pickPositions = new Float32Array(ids.length * 2)
    for (let i = 0; i < ids.length; i++) {
      const attrs = surface.attrsById.get(ids[i])
      // No attrs (a swap racing a query): parked far off-screen — it loses every hit instead of
      // winning them all from the origin.
      this.pickPositions[2 * i] = attrs ? attrs.x : Number.MAX_SAFE_INTEGER
      this.pickPositions[2 * i + 1] = attrs ? attrs.y : Number.MAX_SAFE_INTEGER
    }
    const ratio = frame.camera.ratio
    cache.node = pickNodeAt({
      px,
      py,
      positions: this.pickPositions,
      ids,
      sizeOf: this.args.sizeOf,
      affine,
      ratio,
    })
    const graph = this.args.getGraph()
    if (!this.pickEdges || this.pickEdges.graph !== graph) {
      const indexOf = new Map(ids.map((id, index) => [id, index] as const))
      const edges: PickEdgeSpec[] = []
      // forEachEdge iterates the CSR edge order — exactly the order the edge program draws in,
      // which is the order last-hit-wins has to run in.
      graph.forEachEdge((edge, attrs, source, target) => {
        const sourceIndex = indexOf.get(source)
        const targetIndex = indexOf.get(target)
        if (sourceIndex === undefined || targetIndex === undefined) return
        const size = attrs.size
        edges.push({ key: edge, source: sourceIndex, target: targetIndex, size: typeof size === 'number' ? size : 1 })
      })
      this.pickEdges = { graph, edges }
    }
    cache.edge = pickEdgeAt({
      px,
      py,
      positions: this.pickPositions,
      ids,
      edges: this.pickEdges.edges,
      sizeOf: this.args.sizeOf,
      affine,
      ratio,
    })
    // The commit-window guard: between the swap effects, the surface can briefly describe the
    // INCOMING picture while the renderer still holds the outgoing graph. An id the current
    // graph does not contain would crash the dispatcher's hover state, so a non-member answer is
    // dropped — stock could never name one, its buffer held only drawn items.
    if (cache.node && !graph.hasNode(cache.node)) cache.node = null
    return cache
  }
}