// The CPU-picking cache + suspension discipline + generation bump, extracted (verbatim behaviour)
// from GraphView's mount effect (~:1692-1763) into a reusable, node-testable module.
//
// E3 module rule: input/* depends on viewTransform + settings + rafLoop and nothing React/DOM.
// This module is purely arithmetic over the injected mirrors + frame + graph.
//
// IT STAYS THE ALGEBRA'S CACHE, NOT THE ALGEBRA. The actual hit tests (pickNodeAt/pickEdgeAt in
// lib/cpuPicking.ts) are untouched — that is the "picking ALGEBRA that stays". This class owns
// only: the once-per-generation cache entry, the freshness window (current-or-previous
// generation), the one-`bump()`-per-frame generation clock, the dense mirrors the scans read, the
// per-picture edge list and its spatial index, and the commit-window hasNode guard.
//
// THE ≤1-FRAME CONTRACT. A query whose cache entry was computed under THIS frame generation OR THE
// PREVIOUS one (`gen - cache.gen <= 1`) and within `epsilon` px of the cached pointer position
// answers from the cache (O(1)); anything else recomputes on demand.
//
// WHAT THE HOT-PATH DIET CHANGED HERE (T1-T3):
//
//  * ONE PICK PER FRAME. `precompute()` used to force a full compute unconditionally — including
//    when the event path had ALREADY computed at that exact pointer position moments earlier, so a
//    single pointer move paid two complete node+edge scans (the flame chart's two `pickEdgeAt`
//    blocks per tick). The frame now owns the pick outright: `pick()` is called once per frame from
//    the tick, the hover machine consumes its result, and the mousemove path computes NOTHING.
//    `nodeAt`/`edgeAt` survive only for the synchronous press/click answers, cache-served when
//    fresh and computed on miss (a click is a rare event; a miss there is fine).
//
//  * THE SCANS READ THE FRAME'S TRUTH. `computePickAt` no longer refills positions from
//    `attrsById.get(id)` per node, and no longer resolves a size through a five-frame closure stack
//    per node. Both come out of the dense mirrors the frame fills once (src/input/pickMirror.ts).
//
//  * THE EDGE SCAN IS INDEXED. When the world is at rest a uniform world-space grid over the cells each edge segment crosses
//    (src/lib/edgeGrid.ts) narrows 43k edges to a handful of candidates. While the world is MOVING
//    the grid is dropped and the full scan runs — exactly today's behaviour, so the moving case
//    cannot regress — and the grid is rebuilt lazily on the first pick after the world settles.
//    The grid is WORLD space, so pan and zoom never invalidate it: hovering a parked graph, which
//    is the case that matters, builds it once and reuses it forever.
//
//  * THE EDGE SCAN IS SKIPPED WHEN A NODE WON. Node beats edge in every consumer (the dispatcher's
//    precedence and the interaction listeners alike), so an edge answer computed under a node hit
//    was always thrown away. It is no longer computed.

import { nearestNodeAt, pickNodeAt, pickEdgeAt, MIN_EDGE_THICKNESS } from '../lib/cpuPicking.ts'
import type { PickEdgeSpec } from '../lib/cpuPicking.ts'
import { buildEdgeGrid, queryEdgeGrid } from '../lib/edgeGrid.ts'
import type { EdgeGrid } from '../lib/edgeGrid.ts'
import { PickMirror } from './pickMirror.ts'
import type { PickMirrorSurface } from './pickMirror.ts'
import { viewportAffine } from '../render/viewTransform.ts'
import type { ViewFrame } from '../render/viewTransform.ts'
import { ZOOM_TO_SIZE_RATIO } from '../render/settings.ts'

// ---------------------------------------------------------------------------------------------
// Types parameterizing the cache
// ---------------------------------------------------------------------------------------------

/** The displayed node surface in paint order (the flex surface; the displayed set during a
 *  transition, ghosts included — ghosts are drawn, so ghosts are pickable). */
export type FlexSurfaceLike = PickMirrorSurface

/** The graph whose paint order (CSR edge order) defines last-hit-wins, plus the commit-window
 *  hasNode guard. Structurally satisfied by GraphStore. */
export interface PickCacheGraph {
  forEachEdge(cb: (edge: string, attrs: { size?: unknown }, source: string, target: string) => void): void
  hasNode(id: string): boolean
}

export interface PickCacheArgs {
  /** The current displayed node surface (null when none exists / empty). */
  getSurface: () => FlexSurfaceLike | null
  /**
   * Effective DRAWN size; `<= 0` means hidden (unhittable) — via the reducer's exact resolution.
   * Called ONCE PER NODE PER MIRROR FILL, never per pick: the frame fills the mirror from the
   * position-write step and every scan afterwards indexes the resulting array. It survives as a
   * dependency only so a pick arriving before the frame's first fill (a click inside the commit
   * window of a swap) can still fill on demand rather than answering blind.
   */
  sizeOf: (id: string) => number
  /** One consistent frame (bbox + camera + dimensions + padding), or null when unbuildable. */
  getFrame: () => ViewFrame | null
  /** The live graph the renderer is showing (its CSR order plus the hasNode guard). */
  getGraph: () => PickCacheGraph
  /** Cache-serve epsilon in px (default 1 — PICK_EPSILON_PX). */
  epsilon?: number
}

export interface PickResult {
  node: string | null
  edge: string | null
}

interface PickCacheEntry extends PickResult {
  gen: number
  px: number
  py: number
}

/**
 * The extraction unit from GraphView: a `bump()` per frame, `fillMirror()` from the frame's
 * position-write step, `pick()` as THE frame's one hit test, and `nodeAt`/`edgeAt` for the
 * synchronous press/click answers.
 */
export class PickCache {
  private readonly args: PickCacheArgs
  private gen = 0
  private cache: PickCacheEntry | null = null
  /** The dense mirrors the scans read — filled once per frame by the owner. */
  readonly mirror = new PickMirror()
  private pickEdges: { graph: unknown; surface: unknown; edges: PickEdgeSpec[]; maxSize: number } | null = null
  private grid: EdgeGrid | null = null
  private worldMoving = true
  private candidates = new Int32Array(0)
  /** Diagnostics: how many edges the last edge test actually looked at (bench/QA hook). */
  lastEdgeCandidates = 0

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
   * DISPLAYED SURFACE being re-aimed at a different node set (GraphView.setFlexSurface). A
   * generation bump means "the picture may have moved"; this means "the cached id may not even
   * exist any more", and it is the only correct response to a surface swap. The mirrors and the
   * edge index go with it: their indices are indices into the OLD surface.
   */
  invalidate(): void {
    this.cache = null
    this.mirror.invalidate()
    this.pickEdges = null
    this.grid = null
    this.worldMoving = true
  }

  /**
   * THE STEADY-FRAME MIRROR ADOPT (the P0/P1 hot-path cut, from GraphView post-repaint): adopt the
   * display cache's `positions`/`pickSizes` into the mirror O(1) — replacing the frame's old
   * step-3.5 `fillMirror` Map-lookup fill AND its `sizeOf` sweep — and gate the edge grid on world
   * movement, exactly as `fillMirror` did. `count` is the cache's live filled node count (clamped to
   * the surface inside the mirror).
   *
   * `worldMoved` says whether this frame actually moved any world coordinate: a moving world drops
   * the edge grid (the scans fall back to the full linear pass); a still world keeps it so the next
   * pick can build/reuse it.
   *
   * `fillMirror` (and `mirror.fill`/`fillSizes`) remain for the O(n) fallback — picks arriving
   * OUTSIDE a frame (a click inside a swap's commit window, a pre-first-repaint query) and for the
   * no-pointer/lazy-size behaviours the tests pin.
   */
  adoptMirror(
    surface: FlexSurfaceLike | null,
    positions: Float32Array,
    pickSizes: Float32Array,
    count: number,
    worldMoved: boolean,
  ): void {
    if (!surface) {
      this.invalidate()
      return
    }
    this.mirror.adoptCache(surface, positions, pickSizes, count)
    if (worldMoved) {
      this.grid = null
      this.worldMoving = true
    } else {
      this.worldMoving = false
    }
  }

  /**
   * The O(n) mirror fill (the frame's pre-P1 shape, kept for tests and as the documented fallback):
   * from the position-write step, after this frame's coordinates are settled and before the repaint.
   *
   * `worldMoved` drives the edge grid (see `adoptMirror`). `withSizes` false fills positions only —
   * the caller's way of saying "no pointer is being tracked, nothing will pick this frame"; a pick
   * that happens anyway fills them on demand.
   */
  fillMirror(worldMoved: boolean, withSizes = true): void {
    this.mirror.fill(this.args.getSurface(), withSizes ? this.args.sizeOf : null)
    if (worldMoved) {
      this.grid = null
      this.worldMoving = true
    } else {
      this.worldMoving = false
    }
  }

  /**
   * THE FRAME'S PICK. One full compute at the frame's pointer, whose result drives the hover
   * machine. Returns the same shape the sync accessors serve.
   */
  pick(x: number, y: number): PickResult {
    return this.computePickAt(x, y)
  }

  /** The last answer, whatever position it was computed at (the hover machine's "what is under
   *  the pointer right now" after `pick`). */
  current(): PickResult {
    return this.cache ?? { node: null, edge: null }
  }

  nodeAt(x: number, y: number): string | null {
    return this.cachedPickAt(x, y).node
  }

  edgeAt(x: number, y: number): string | null {
    return this.cachedPickAt(x, y).edge
  }

  /**
   * The nearest node within `slopPx` of (x, y) — antigravity's "what did that wheel mean?" query
   * (lib/cpuPicking.ts nearestNodeAt).
   *
   * DELIBERATELY UNCACHED. It answers a different question from `pick`, so it must not overwrite the
   * one held answer the hover machine and the press path both read — and it runs at most once per
   * wheel EVENT over the frame's already-filled mirror, which is microseconds at this app's scale.
   * The mirror is filled on demand for the same reason `computePickAt` does it: a wheel can arrive
   * inside a swap's commit window.
   *
   * `accept` is the caller's candidacy filter, passed INTO the scan rather than applied to its answer
   * (see cpuPicking `NearestNodeArgs.accept`): the nearest body is routinely an ineligible one, and
   * post-filtering turns "aim a little further out" into "the gesture does nothing".
   */
  nearestNodeWithin(x: number, y: number, slopPx: number, accept?: (id: string) => boolean): string | null {
    if (!(slopPx > 0)) return null
    const surface = this.args.getSurface()
    if (!surface || surface.ids.length === 0) return null
    const frame = this.args.getFrame()
    if (!frame) return null
    const affine = viewportAffine(frame)
    if (!affine) return null
    const mirror = this.mirror
    if (!mirror.filled || mirror.surface !== surface) mirror.fill(surface, this.args.sizeOf)
    else if (!mirror.sizesFilled) mirror.fillSizes(this.args.sizeOf)
    const hit = nearestNodeAt({
      px: x,
      py: y,
      positions: mirror.positions,
      ids: mirror.ids,
      sizes: mirror.sizes,
      affine,
      ratio: frame.camera.ratio,
      count: mirror.count,
      slopPx,
      accept,
    })
    // The same commit-window guard `pick` applies: an id the renderer's graph does not hold is not a
    // legal answer for anything downstream.
    return hit && this.args.getGraph().hasNode(hit) ? hit : null
  }

  // --- internals ------------------------------------------------------------------------------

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
    this.lastEdgeCandidates = 0
    const surface = this.args.getSurface()
    if (!surface || surface.ids.length === 0) return cache
    const frame = this.args.getFrame()
    if (!frame) return cache
    const affine = viewportAffine(frame)
    if (!affine) return cache
    // A surface that has never been mirrored (a query landing before the frame's first fill — a
    // click inside a swap's commit window) fills on demand: the same "compute on miss" the cache
    // has always done, one level down. In steady state this branch is never taken, because the
    // frame fills the mirror every tick before anything can ask.
    const mirror = this.mirror
    if (!mirror.filled || mirror.surface !== surface) mirror.fill(surface, this.args.sizeOf)
    else if (!mirror.sizesFilled) mirror.fillSizes(this.args.sizeOf)
    const ids = mirror.ids
    const count = mirror.count
    const ratio = frame.camera.ratio
    cache.node = pickNodeAt({
      px,
      py,
      positions: mirror.positions,
      ids,
      sizes: mirror.sizes,
      affine,
      ratio,
      count,
    })
    // The commit-window guard: between the swap effects, the surface can briefly describe the
    // INCOMING picture while the renderer still holds the outgoing graph. An id the current
    // graph does not contain would crash the dispatcher's hover state, so a non-member answer is
    // dropped — stock could never name one, its buffer held only drawn items.
    const graph = this.args.getGraph()
    if (cache.node && !graph.hasNode(cache.node)) cache.node = null
    // NODE BEATS EDGE, everywhere: the dispatcher's hover machine and its interaction listeners
    // both ask for a node first and only consult the edge when that missed. An edge answer under a
    // node hit was computed and discarded on every single pick — 43k segment tests at the "thicc"
    // fixture, for nothing.
    if (cache.node) return cache
    cache.edge = this.pickEdge(px, py, affine, ratio, surface, graph)
    return cache
  }

  private pickEdge(
    px: number,
    py: number,
    affine: { k: number; tx: number; ty: number; ySign: number },
    ratio: number,
    surface: FlexSurfaceLike,
    graph: PickCacheGraph,
  ): string | null {
    const mirror = this.mirror
    const built = this.ensureEdges(graph, surface, mirror.ids)
    if (built.edges.length === 0) return null

    // The grid, when the world is still. Built lazily so a frame nobody picks in pays nothing.
    if (!this.grid && !this.worldMoving) {
      this.grid = buildEdgeGrid({
        edges: built.edges,
        positions: mirror.positions,
        nodeCount: mirror.count,
      })
    }
    const grid = this.grid
    if (!grid) {
      this.lastEdgeCandidates = built.edges.length
      return pickEdgeAt({
        px,
        py,
        positions: mirror.positions,
        edges: built.edges,
        sizes: mirror.sizes,
        affine,
        ratio,
      })
    }

    // The query point, back in world space (the grid is world space so the camera never
    // invalidates it), and the world radius that covers the widest edge the picture can draw.
    const wx = (px - affine.tx) / affine.k
    const wy = (py - affine.ty) / (affine.k * affine.ySign)
    const sizeRatio = ZOOM_TO_SIZE_RATIO(ratio)
    const maxHalfWidthPx = Math.max(built.maxSize / sizeRatio, MIN_EDGE_THICKNESS)
    const radius = maxHalfWidthPx / Math.abs(affine.k)
    if (this.candidates.length < grid.items.length) this.candidates = new Int32Array(grid.items.length)
    const n = queryEdgeGrid(grid, wx, wy, radius, this.candidates)
    this.lastEdgeCandidates = n
    if (n === 0) return null
    return pickEdgeAt({
      px,
      py,
      positions: mirror.positions,
      edges: built.edges,
      sizes: mirror.sizes,
      affine,
      ratio,
      candidates: this.candidates,
      candidateCount: n,
    })
  }

  /** The displayed edge list, in CSR (paint) order, endpoints as indices into the surface. Built
   *  once per (graph, surface) pair — BOTH, because the indices are the surface's and a surface
   *  re-aim under an unchanged graph would leave them pointing at the wrong nodes. */
  private ensureEdges(
    graph: PickCacheGraph,
    surface: FlexSurfaceLike,
    ids: readonly string[],
  ): { edges: PickEdgeSpec[]; maxSize: number } {
    const held = this.pickEdges
    if (held && held.graph === graph && held.surface === surface) return held
    const indexOf = new Map<string, number>()
    for (let i = 0; i < ids.length; i++) indexOf.set(ids[i], i)
    const edges: PickEdgeSpec[] = []
    let maxSize = 1
    // forEachEdge iterates the CSR edge order — exactly the order the edge program draws in,
    // which is the order last-hit-wins has to run in.
    graph.forEachEdge((edge, attrs, source, target) => {
      const sourceIndex = indexOf.get(source)
      const targetIndex = indexOf.get(target)
      if (sourceIndex === undefined || targetIndex === undefined) return
      const raw = attrs.size
      const size = typeof raw === 'number' ? raw : 1
      if (size > maxSize) maxSize = size
      edges.push({ key: edge, source: sourceIndex, target: targetIndex, size })
    })
    const next = { graph, surface, edges, maxSize }
    this.pickEdges = next
    this.grid = null
    return next
  }
}
