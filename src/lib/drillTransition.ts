import type { GraphNode } from '../types/graph.ts'
import type { BBox, MutablePosition } from './forceSeam.ts'
import type { KeyedTweenLayer, ReconcileOpts, TweenTarget } from './sage/field/lod/keyedTween.ts'

// The cluster drill/merge transition, kept out of SigmaGraphView so the state machine is testable
// in a node environment (importing the sigma root entry evaluates WebGL2RenderingContext at module
// scope and throws outside a browser).
//
// WHY A UNION GRAPH: IcebugSigmaGraph cannot add or remove nodes after construction, so every
// structural change is "build a new graph, call renderer.setGraph". A hard swap is what the drill
// looked like before this phase. To animate it we set an intermediate UNION graph — every node of
// the incoming graph plus every node that is leaving — and hand its positions to the vendored
// KeyedTweenLayer for the length of the transition. Only the INCOMING graph's edges are in the
// union: an exiting node's edges point at nodes that may not exist any more, and a ghost trailing
// its old edges reads as a glitch rather than as a merge.
//
// WHOSE OBJECTS ARE WHOSE: the union graph is built so that every node it shares with the incoming
// graph reuses THAT graph's attribute object. Both IcebugSigmaGraph instances therefore hold the
// same objects for the shared nodes, so one write moves both, and the final `setGraph(newGraph)`
// at the end of the transition is a swap with no jump: the incoming graph's coordinates are already
// exactly what the last transition frame drew.
//
// THE SEED IS THE INTERRUPTION STORY: at every transition start the layer is cleared and reconciled
// ONCE against the outgoing set at its CURRENT DISPLAYED position and size. That single seed frame
// is a no-op ease (every sprite is born on its own target), so it costs nothing visually, and it
// means the layer's sprite state is always rebuilt from the current visual truth rather than
// accumulated across drills. A second drill mid-transition therefore re-seeds from wherever the
// ghosts and survivors happen to be on screen right now and continues from there — there is no
// stale key to leak into the next adoption.

/** EMA factor per frame, from the demo's AGG_EASE (DemoCanvas.vue:184). ~15 frames (250ms at
 *  60fps) to fade a size-10 node out, ~21 (350ms) for the largest cluster node (size 34). */
export const TRANSITION_EASE = 0.18

/** Delete a vanished sprite once its eased radius drops below this. In sigma SIZE units (the
 *  same units `getNodeSize` returns), where the smallest real node is 4 and the biggest cluster
 *  node is 34 — 0.4 is comfortably sub-pixel. From the demo's EXIT_R. */
export const TRANSITION_EXIT_RADIUS = 0.4

/** Adoption / merge reach, as a fraction of the pinned frame's larger dimension.
 *
 *  Both radii are WORLD units, and they are derived from the pinned normalization frame rather
 *  than from node sizes because they are compared against node DISTANCES, not sizes. Measured on
 *  the clustered fixture (settled, linkDistance 40): the level-1 graph spans 35 world units, the
 *  level-0 graph 47, a leaf drill 187, the flat 25-node graph 404. The worst reach a drill asks
 *  for is a leaf node at the rim of the 187-unit graph finding the cluster ghost it came from near
 *  the origin — about 116 units. 0.75 of the frame covers that with room to spare, and because the
 *  pin still carries its 1.5x growth padding while the new layout relaxes, the effective reach is
 *  more like 1.1-1.5x the true extent. That is deliberate: adoption and merge should essentially
 *  always find their counterpart (children burst out of the parent cluster, members slide into
 *  their successor cluster), and the radius exists only to stop an absurd cross-graph yank when
 *  the two layouts happen to sit far apart. */
export const TRANSITION_RADIUS_FRACTION = 0.75

/** How close a surviving sprite must be to its live kernel target before the transition is allowed
 *  to end, as a fraction of the pinned frame. The EMA never reaches its target exactly, and the
 *  targets are still moving while the new layout settles; handing position ownership back to the
 *  plain per-frame write while sprites still lag would snap that lag away. At the fit camera the
 *  graph spans roughly 740px, so 0.1% of the frame is under a pixel. */
export const TRANSITION_END_EPSILON_FRACTION = 0.001

/** Safety net: end the transition unconditionally after this many frames (3s at 60fps). A kernel
 *  that never stops moving would otherwise hold the union graph forever. */
export const TRANSITION_MAX_FRAMES = 180

/** One node of the outgoing (currently drawn) picture: the node itself plus the position and size
 *  it is being drawn at RIGHT NOW — not its resting layout position. */
export interface OutgoingNode {
  node: GraphNode
  x: number
  y: number
  size: number
}

export interface TweenFrameResult {
  /** Sprites still travelling out: present in the layer, absent from this frame's targets. */
  exitingRemaining: number
  /** Largest distance from a surviving sprite to its live target, in world units. */
  maxDelta: number
}

/** Larger dimension of a bounding box — the world-unit scale every radius below is expressed in. */
export function bboxSpan(bbox: BBox | null): number {
  if (!bbox) return 0
  return Math.max(bbox.x[1] - bbox.x[0], bbox.y[1] - bbox.y[0])
}

/** Reconcile knobs for a frame, scaled to the world size of the pinned frame. */
export function reconcileOptsFor(frameSpan: number): ReconcileOpts {
  const radius = Math.max(1, frameSpan) * TRANSITION_RADIUS_FRACTION
  return {
    ease: TRANSITION_EASE,
    adoptRadius: radius,
    mergeRadius: radius,
    exitRadius: TRANSITION_EXIT_RADIUS,
  }
}

export function transitionEndEpsilon(frameSpan: number): number {
  return Math.max(1e-6, Math.max(1, frameSpan) * TRANSITION_END_EPSILON_FRACTION)
}

/**
 * The union node list: every incoming node in its own order, then every outgoing node that the
 * incoming graph does not contain. Incoming order is preserved first so that the dense slot of a
 * surviving node is unchanged for as long as possible, and the exiting tail is appended in the
 * order it was handed over (duplicates collapse — `outgoing` may legitimately name a node twice
 * when a previous transition is being interrupted).
 */
export function unionNodes(
  nextNodes: readonly GraphNode[],
  outgoing: readonly OutgoingNode[],
): { nodes: GraphNode[]; exitingIds: string[] } {
  const nextIds = new Set(nextNodes.map(node => node.id))
  const nodes = nextNodes.slice()
  const exitingIds: string[] = []
  const seen = new Set<string>()
  for (const item of outgoing) {
    const id = item.node.id
    if (nextIds.has(id) || seen.has(id)) continue
    seen.add(id)
    nodes.push(item.node)
    exitingIds.push(id)
  }
  return { nodes, exitingIds }
}

/**
 * The seed frame's targets: every outgoing node at exactly the position and size it is drawn at.
 * Reconciling these into a freshly cleared layer creates one sprite per drawn node sitting on its
 * own target, which is what makes the first real transition frame see the true visual state as
 * "the sprites that are exiting" (adoption sources) rather than as a resting layout.
 */
export function seedTargets(outgoing: readonly OutgoingNode[]): TweenTarget[] {
  return outgoing.map(item => ({
    key: item.node.id,
    x: item.x,
    y: item.y,
    radius: item.size,
    count: 1,
  }))
}

/**
 * Refill the reused target array from the kernel's live output and return how many slots are
 * valid. One target per INCOMING node — that is what makes every other sprite in the layer read as
 * exiting — with `ids`/`positions` crossing the dense-index seam the same way `writePositions`
 * does: `ids[i]` names the node in slot i (lexical order, NOT insertion order).
 *
 * The objects are recycled rather than rebuilt because this runs every frame of every drill, and
 * `radius` is re-read from `sizeOf` each time so that a size that depends on the incoming graph's
 * degrees is picked up as soon as it is available.
 */
export function fillTweenTargets(
  targets: TweenTarget[],
  ids: readonly string[],
  positions: Float32Array,
  nodesById: ReadonlyMap<string, GraphNode>,
  sizeOf: (node: GraphNode) => number,
): number {
  let n = 0
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]
    const node = nodesById.get(id)
    if (!node) continue
    let target = targets[n]
    if (!target) {
      target = { key: id, x: 0, y: 0, radius: 1, count: 1 }
      targets[n] = target
    }
    target.key = id
    target.x = positions[2 * i]
    target.y = positions[2 * i + 1]
    target.radius = sizeOf(node)
    target.count = 1
    n += 1
  }
  return n
}

/**
 * One transition frame: reconcile the layer against this frame's targets (which are the LIVE
 * kernel positions of the incoming graph, re-read every frame because the new layout is still
 * settling), then publish the eased result.
 *
 * Publishing means two writes. Position goes straight into the attribute objects the union graph
 * retained, exactly like the plain path's `writePositions`. Size goes into `sizeById`, which the
 * node reducer consults ahead of `getNodeSize` — that is what makes an exiting node visibly shrink
 * away instead of holding full size until it is deleted. Every exiting id the layer has already
 * dropped is pinned at size 0 so it stays invisible for the rest of the transition rather than
 * popping back to its resting size.
 *
 * `pinnedKey` is the node the user is DRAGGING, if any. The tween is the sole displayed-position
 * writer while a transition runs, so without this a dragged node rubber-bands after the pointer at
 * the ease rate — and worse, its target moves every single frame, so `maxDelta` never falls under
 * the end epsilon and the transition can only end at the 180-frame cap. Snapping that one sprite
 * onto its target after the ease fixes both at once: the node sits exactly under the pointer, its
 * lag is zero so it cannot hold the transition open, and the sprite state stays consistent, so
 * nothing jumps when the drag ends and the ease takes the key back.
 */
export function applyTweenFrame(
  layer: KeyedTweenLayer,
  targets: readonly TweenTarget[],
  opts: ReconcileOpts,
  attrsById: Map<string, MutablePosition>,
  sizeById: Map<string, number>,
  exitingIds: readonly string[],
  pinnedKey?: string | null,
): TweenFrameResult {
  layer.reconcile(targets, opts)

  let exitingRemaining = 0
  let maxDelta2 = 0
  sizeById.clear()
  for (const sprite of layer.live) {
    if (pinnedKey !== undefined && pinnedKey !== null && sprite.key === pinnedKey && sprite.seen) {
      sprite.x = sprite.targetX
      sprite.y = sprite.targetY
    }
    const attrs = attrsById.get(sprite.key)
    if (attrs) {
      attrs.x = sprite.x
      attrs.y = sprite.y
    }
    sizeById.set(sprite.key, sprite.radius)
    if (!sprite.seen) {
      exitingRemaining += 1
      continue
    }
    const dx = sprite.targetX - sprite.x
    const dy = sprite.targetY - sprite.y
    const d2 = dx * dx + dy * dy
    if (d2 > maxDelta2) maxDelta2 = d2
  }
  for (const id of exitingIds) {
    if (!sizeById.has(id)) sizeById.set(id, 0)
  }

  return { exitingRemaining, maxDelta: Math.sqrt(maxDelta2) }
}

/**
 * Is the transition over? Both halves have to hold: nothing is still travelling out, AND the
 * survivors have caught up with their targets (see TRANSITION_END_EPSILON_FRACTION). The frame cap
 * is the safety net, not the normal exit.
 */
export function isTransitionDone(result: TweenFrameResult, frames: number, epsilon: number): boolean {
  if (frames >= TRANSITION_MAX_FRAMES) return true
  return result.exitingRemaining === 0 && result.maxDelta <= epsilon
}
