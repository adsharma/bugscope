// THE PICK MIRROR — the frame's truth about the displayed surface, in dense typed arrays.
//
// WHAT IT REPLACES (the hot-path diet, T2). Every `computePickAt` used to rebuild the world
// position array from scratch (`attrsById.get(id)` per node — a Map lookup per node PER PICK) and
// then resolve every node's size through a five-frame closure stack (`pickSizeOf -> sizeOf ->
// effectiveNodeSize -> getNodeSize -> the App closure`). At 15k nodes and two or three picks per
// frame that was ~45k Map lookups and ~45k five-deep calls per frame, for two values the frame had
// ALREADY resolved: the position write had just written every node's coordinates, and the display
// pipeline's node pass had just resolved every node's drawn size.
//
// So the frame mirrors them ONCE, into two dense arrays in surface (paint) order, and the picking
// algebra indexes those arrays instead of asking anybody anything.
//
// WHERE IT IS FILLED, and why that is safe (the ordering decision). GraphView fills the mirror in
// the FRAME's position-write step — right after `writePositions`/`applyBandFrame` + `stepTransition`
// have settled this frame's coordinates, and BEFORE the repaint. The pick then runs at the TOP of
// the next frame, so it reads the mirror the previous frame wrote. That is byte-for-byte the
// staleness the pick already had: the old `raf.before` precompute also ran before this frame's
// tick, over `attrsById` as the PREVIOUS frame's position write left it. Nothing got staler; the
// render order did not move; and the label pass (which runs post-render and used to do this exact
// Map-per-node refill for itself) now derives its screen array from the mirror instead, so the
// whole frame does ONE dense fill where it used to do one for labels plus one per pick.
//
// HIDDEN FALLS OUT OF THE SIZE ARRAY. The caller mirrors the resolver's effective drawn size with
// the reducer's own hidden convention already applied (`<= TRANSITION_HIDE_BELOW` becomes 0), which
// is precisely the `<= 0 means never hit` rule `pickNodeAt`/`pickEdgeAt` enforce. There is no
// second hidden test anywhere, and no way for one to drift.
//
// GROW-ONLY, like every other per-frame array in this app: the buffers only ever get bigger, and
// `count` says how much of them is live. A shrunk surface leaves a stale tail that the scans never
// reach.

/** The displayed node surface the mirror is taken from (structurally GraphView's FlexSurface). */
export interface PickMirrorSurface {
  ids: string[]
  attrsById: Map<string, { x: number; y: number }>
}

/** A node with no attributes (a swap racing a fill) is parked here — off in the corner of the
 *  world, where it loses every hit instead of winning them all from the origin. Same sentinel the
 *  old in-line refill used. */
const NO_POSITION = Number.MAX_SAFE_INTEGER

export class PickMirror {
  /** Node ids in paint order — the live surface's own array, held by reference. */
  ids: readonly string[] = []
  /** Dense interleaved WORLD positions, `ids` order. */
  positions: Float32Array = new Float32Array(0)
  /** Effective DRAWN size per index, hidden already collapsed to 0. */
  sizes: Float32Array = new Float32Array(0)
  /** How many leading entries are live this fill. */
  count = 0
  /** The surface object the current contents describe — identity, so a swap is detectable. */
  surface: PickMirrorSurface | null = null
  /** True once POSITIONS have been filled for the CURRENT surface. */
  filled = false
  /** True once SIZES have been filled for the current positions. See `fill`. */
  sizesFilled = false
  /** True while `positions` is an ADOPTED (display-cache-owned) array the mirror must not write. */
  private adoptedPositions = false
  /** True while `sizes` is an adopted array. Cleared independently — the halves reallocate apart. */
  private adoptedSizes = false

  /**
   * Refill the mirrors from the live surface — the ONE Map-per-node loop of the frame.
   *
   * `sizeOf` is the style authority's effective drawn size with hidden already zeroed, and it is
   * OPTIONAL: passing null fills positions only, which is what the frame does while no pointer is
   * being tracked. The positions half has to run regardless (the label pass reads it, and it is
   * cheaper than the Map-per-node refill the label pass used to do for itself); the sizes half is
   * measurably more expensive — it resolves the whole style channel stack per node, 0.20ms of a
   * 0.60ms fill at 15k nodes — and is pure waste when nothing will pick this frame. A pick that
   * arrives anyway (the frame the pointer first appears on) fills them on demand through
   * `fillSizes`, which is the same "compute on miss" the answer cache has always done.
   */
  fill(surface: PickMirrorSurface | null, sizeOf: ((id: string) => number) | null): void {
    if (!surface) {
      this.invalidate()
      return
    }
    const ids = surface.ids
    const n = ids.length
    // OWNERSHIP GUARD: after adoptCache the held array IS the display cache's — the mirror must
    // never write it (paintOverlays reads it). A compute-on-miss fill reallocates an owned buffer
    // first; the donated array's length is never the trigger, the adoption flag is.
    if (this.adoptedPositions || this.positions.length < n * 2) {
      this.positions = new Float32Array(n * 2)
      this.adoptedPositions = false
    }
    const positions = this.positions
    const attrsById = surface.attrsById
    for (let i = 0; i < n; i++) {
      const attrs = attrsById.get(ids[i])
      if (attrs) {
        positions[2 * i] = attrs.x
        positions[2 * i + 1] = attrs.y
      } else {
        positions[2 * i] = NO_POSITION
        positions[2 * i + 1] = NO_POSITION
      }
    }
    this.ids = ids
    this.count = n
    this.surface = surface
    this.filled = true
    this.sizesFilled = false
    if (sizeOf) this.fillSizes(sizeOf)
  }

  /** The sizes half, over whatever `fill` last established as the live prefix. */
  fillSizes(sizeOf: (id: string) => number): void {
    const ids = this.ids
    const n = this.count
    // Same ownership guard as fill(): a donated pickSizes array is the pipeline's to write, not ours.
    if (this.adoptedSizes || this.sizes.length < n) {
      this.sizes = new Float32Array(n)
      this.adoptedSizes = false
    }
    const sizes = this.sizes
    for (let i = 0; i < n; i++) sizes[i] = sizeOf(ids[i])
    this.sizesFilled = true
  }

  /** Forget the contents (a surface re-aim: the ids may not even exist any more). */
  invalidate(): void {
    this.filled = false
    this.sizesFilled = false
    this.surface = null
    this.count = 0
    this.ids = []
  }

  /**
   * THE STEADY-FRAME ADOPT (the P0/P1 hot-path cut): adopt the display cache's arrays directly
   * instead of the O(n) `fill` Map-lookup pass + the O(n) `fillSizes` `sizeOf` sweep.
   *
   * SAFE ONLY BECAUSE OF THE P0 IDENTITY: for every displayed surface (plain, band, union — see
   * GraphView's setFlexSurface + the swap effect) the surface's `ids` order IS the display cache's
   * node order, so slot `i` names the same node in both. `positions` (raw world x,y) and
   * `pickSizes` (hidden already collapsed to 0, the pick's `<= 0 means never hit` convention) are
   * therefore ALIASED by reference — O(1), no per-node work. The pipeline wrote `pickSizes` beside
   * `sizes` in its one node pass, so there is no second size authority and no drift.
   *
   * `count` is clamped to the surface length (the stale-tail rule: a cache ahead of the surface in
   * a commit window must not scan nodes the surface does not name). The identity holds in commit
   * windows in BOTH directions because of the union-prefix property: unionNodes builds every
   * incoming node in its own order and appends the exiting tail, and GraphStore preserves
   * insertion order — so incoming order is always a PREFIX of union order, and the count clamp
   * pairs slots correctly whether surface=final/cache=union or surface=union/cache=incoming.
   *
   * OWNERSHIP: the adopted arrays belong to the display cache — the mirror never writes them.
   * Any later fill/fillSizes reallocates owned buffers first (the adopted flags), so a
   * compute-on-miss can never write through into paintable state. Callers re-adopt EVERY frame
   * because `cache.ensure()` reallocates the arrays when the graph grows; adoption is O(1) so
   * re-adopting is free. `fill`/`fillSizes` remain for picks arriving OUTSIDE a frame (a click in
   * a swap's commit window, a pre-first-repaint query) — the same "compute on miss" fallback.
   */
  adoptCache(
    surface: PickMirrorSurface,
    positions: Float32Array,
    pickSizes: Float32Array,
    count: number,
  ): void {
    // An empty adopt must not claim coverage: filled=true with count 0 would answer null for
    // everything AND suppress pickCache's compute-on-miss fallback. (A genuinely empty surface is
    // already short-circuited upstream; this guards the degenerate call.)
    if (count <= 0) {
      this.invalidate()
      return
    }
    this.ids = surface.ids
    this.positions = positions
    this.sizes = pickSizes
    this.adoptedPositions = true
    this.adoptedSizes = true
    this.count = Math.min(count, surface.ids.length)
    this.surface = surface
    this.filled = true
    this.sizesFilled = true
  }

  /**
   * Write the label competition's screen-convention position array from the mirror — the same
   * `[x, y * ySign]` `fillFlexPositions` produced, minus the Map lookup per node. Returns false
   * when the mirror does not describe `surface` (the caller then does its own refill).
   */
  writeFlexPositions(surface: PickMirrorSurface, ySign: number, out: Float32Array): boolean {
    if (!this.filled || this.surface !== surface) return false
    const n = Math.min(this.count, out.length >> 1)
    const positions = this.positions
    for (let i = 0; i < n; i++) {
      out[2 * i] = positions[2 * i]
      out[2 * i + 1] = positions[2 * i + 1] * ySign
    }
    return true
  }
}
