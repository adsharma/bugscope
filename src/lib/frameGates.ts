// THE FRAME'S THREE GATES — the predicates that decide how much of a frame actually runs.
//
// They live here, as pure functions over booleans, for one reason: they are the load-bearing half of
// the one-loop frame assembly ("looping through each node once, instead of once per rendering
// context"), and the other half of that sentence is "and not at all when nothing moved". A gate that
// only exists inline in a React callback cannot be asserted; these are asserted in
// frameGates.test.ts, node-side, exhaustively.
//
// GraphView's frame() is the only caller. Each gate's doc states the invariant it protects; the
// frame's own header states the order they run in.

/** What decides whether the frame runs its ONE node pass + ONE edge pass at all. */
export interface AssemblyGate {
  /**
   * Did any WORLD coordinate or style channel move this tick? (`!atRest || bandApplied` in the
   * frame: the kernel advanced, the layout is not settled, a transition is live, or a band frame was
   * applied.) The same pair the pick mirror's edge-grid gate consumes.
   */
  worldMoved: boolean
  /**
   * Did the LABEL COMPETITION move its set since the last assembly? A frame paints the set the
   * PREVIOUS frame's pass produced (the documented order), and the set is folded into every node's
   * resolved `label`, so a changed set owes an assembly even over a perfectly still world — a pan of
   * a settled graph is exactly that case.
   */
  labelSetDirty: boolean
  /** Was a drag reading consumed? The pin lands in the kernel this tick; assembling unconditionally
   *  here costs one frame's pass and removes any dependence on how the kernel reports the pin. */
  dragReading: boolean
  /**
   * Did ANTIGRAVITY's disclosure move this tick? (lib/antigravity/disclosure.ts: any well whose q
   * changed, or a kick that decayed.) A live disclosure re-publishes the SIZE channel — every seat's
   * drawn radius is `collideRadius·collideMul`, i.e. a direct function of q — and the resolver folds
   * that channel into every node it visits. The kernel usually moves on the same frames (the gesture
   * holds alpha warm), so this is normally redundant; it is a field of its own because the two are
   * genuinely independent: a well can still be travelling on a frame the kernel reports as settled,
   * and on that frame the sizes on screen are wrong until the pass runs again.
   */
  disclosureDirty: boolean
}

/**
 * Whether to run the assembly (renderer.assembleFrame).
 *
 * WHAT MAKES SKIPPING LEGAL: everything the pass writes — instance buffers, the display cache, the
 * pick mirror's arrays, the extent — is in RAW WORLD coordinates and is a function of the world
 * alone. The camera, the pinned bbox and the viewport reach the picture only through the matrix,
 * which `paint()` rebuilds every time. So a camera move, a bbox re-pin, a resize and a hover change
 * all repaint correctly from buffers an earlier frame filled, and a pointer-only frame over a
 * settled graph does no per-node work whatsoever.
 */
export function shouldAssemble(gate: AssemblyGate): boolean {
  return gate.worldMoved || gate.labelSetDirty || gate.dragReading || gate.disclosureDirty
}

/** What decides whether the label competition re-ranks this tick. */
export interface LabelPassGate {
  /**
   * The frame's own "provably nothing to draw" verdict: settled world, no camera or drag reading
   * consumed, no fit fired, no render owed. Every input the competition reads (surface positions,
   * camera, dimensions, budget) is unchanged when this holds.
   */
  nothingChanged: boolean
  /**
   * A label input changed OUTSIDE the frame, where `nothingChanged` cannot see it: the budget, the
   * focused node, the newly-expanded set, the styling functions, a displayed-surface re-aim, or a
   * viewport resize.
   */
  labelInputsDirty: boolean
}

/**
 * Whether to run the label pass.
 *
 * WHY SKIPPING IS NOT A REGRESSION: the pass is `flex.step` over the whole displayed surface —
 * measured 3.9ms at the 15k fixture — plus a set comparison. On a `nothingChanged` frame its inputs
 * are identical, so the only thing a run advances is flex's own internal ease, and PARKING already
 * abandons that ease mid-flight (the park branch paints one last time only if the final pass moved
 * the set). A pointer swept across a settled graph is a run of exactly these frames.
 */
export function shouldRunLabelPass(gate: LabelPassGate): boolean {
  return !gate.nothingChanged || gate.labelInputsDirty
}

/** What decides whether the assembly may read the kernel's dense buffer directly. */
export interface KernelSourceGate {
  /** Does the kernel have a position buffer at all yet? (An async wasm kernel does not, at first.) */
  hasPositions: boolean
  /** Is a zoom BAND live? A band derives every drawn position itself (centroids + the marriage lerp)
   *  and publishes id-keyed channels, so the assembly consumes ITS output off the attribute objects. */
  bandLive: boolean
  /** Is the renderer holding exactly the graph this frame's kernel describes? In a swap's commit
   *  window it is not: it still holds the OUTGOING graph while the kernel already describes the
   *  incoming one, and feeding the outgoing graph the incoming slots would move a picture that is
   *  about to be replaced. */
  rendererHoldsExpectedGraph: boolean
}

/**
 * Whether the frame hands the assembly `(dense, slotOf)` — the kernel buffer plus the node-order to
 * dense-slot map — instead of "the positions are already on the attribute objects".
 *
 * When this is false and no band is live, the frame still advances the incoming attribute objects
 * with `forceSeam.writePositions` (the Map-per-node walk), which is the one place that function is
 * still the right tool: a window one frame long, over a graph nobody is drawing from yet.
 */
export function shouldTakeKernelPositions(gate: KernelSourceGate): boolean {
  return gate.hasPositions && !gate.bandLive && gate.rendererHoldsExpectedGraph
}
