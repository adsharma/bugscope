// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import type { GraphNode, NormalizedGraphLink } from '../types/graph.ts'
import { mixHex } from './colorMix.ts'
import type { MixHexCache } from './colorMix.ts'
import type { BBox, MutablePosition } from './forceSeam.ts'
import type { KeyedTweenLayer, ReconcileOpts, TweenTarget } from './sage/field/lod/keyedTween.ts'

// The cluster drill/merge transition, kept out of GraphView so the state machine is testable
// in a node environment (importing the sigma root entry evaluates WebGL2RenderingContext at module
// scope and throws outside a browser).
//
// WHAT THIS LAYER OWNS, AND WHAT IT DOES NOT. The kernel owns POSITION — every node in it, entering
// and surviving alike — because it is warm-started from the picture that was on screen (see
// lib/warmSeed.ts and the SeedPlan seam in hooks/useForceLayout.ts). That leaves this layer only
// what the kernel has no opinion about:
//   * GHOSTS — nodes in neither the incoming graph nor the incoming kernel. They are not in any
//     layout, so somebody has to move them: each one eases toward the live position of its
//     SEMANTIC successor (graph/genealogy.ts, handed to the vendored layer as `successorOf`) and
//     shrinks to nothing. A ghost with no successor fades where it stands.
//   * SIZE — a newborn eases 0 -> its own size (a grow-in, so nothing pops into existence at full
//     radius) and a ghost eases its size -> 0.
//   * COLOUR, nodes and edges alike (buildColorFades / applyEdgeFrame). A newborn arrives in its
//     parent's colour; a ghost leaves in its successor's; an edge that only one of the two pictures
//     has fades in or out through the stage colour instead of appearing and vanishing outright.
// Nothing here eases a surviving node's POSITION any more. It used to, and it had to: the incoming
// layout was a fresh Halton lattice, so every survivor teleported and the ease was what hid the
// jump. With the warm start there is no jump left to hide, and easing on top of the kernel would
// only add lag to a picture that is already continuous.
//
// WHY A UNION GRAPH: IcebugSigmaGraph cannot add or remove nodes after construction, so every
// structural change is "build a new graph, call renderer.setGraph". A hard swap is what the drill
// looked like before this phase. To animate it we set an intermediate UNION graph — every node of
// the incoming graph plus every node that is leaving — and keep it on the renderer for as long as
// any ghost is still visible.
//
// WHOSE OBJECTS ARE WHOSE: the union graph is built so that every node it shares with the incoming
// graph reuses THAT graph's attribute object. Both IcebugSigmaGraph instances therefore hold the
// same objects for the shared nodes, so one write moves both, and the final `setGraph(newGraph)`
// at the end of the transition is a swap with no jump: the incoming graph's coordinates are already
// exactly what the last transition frame drew.
//
// WHY THE VENDORED LAYER IS STILL THE RIGHT TOOL, now that it has lost the survivor-position job.
// What is left of KeyedTweenLayer is exactly what is still hard: a keyed sprite set that survives
// being re-seeded mid-flight (the interruption story below), an EMA channel per sprite, an
// exit lifecycle with a deletion threshold, and stable insertion order. Rewriting that as a
// purpose-built exitGhosts.ts would reproduce all four and lose the vendored tests that pin them.
// `nearestWithin` is the one part bugscope no longer reaches: both radii are 0 and `successorOf` is
// always supplied, so it survives only as the vendored fallback path (and its own tests). Left in
// place deliberately — deleting it would be a divergence from upstream that buys nothing.
//
// THE SEED IS THE INTERRUPTION STORY: at every transition start the layer is cleared and reconciled
// ONCE against the outgoing set at its CURRENT DISPLAYED position and size, plus the entering set
// at radius 0. That single seed frame is a no-op ease (every sprite is born on its own target), so
// it costs nothing visually, and it means the layer's sprite state is always rebuilt from the
// current visual truth rather than accumulated across drills. A second drill mid-transition
// therefore re-seeds from wherever the ghosts and survivors happen to be on screen right now and
// continues from there — there is no stale key to leak into the next transition.

/** EMA factor per frame, from the demo's AGG_EASE (DemoCanvas.vue:184). ~15 frames (250ms at
 *  60fps) to fade a size-10 node out, ~21 (350ms) for the largest cluster node (size 34). */
export const TRANSITION_EASE = 0.18

/** Delete a vanished sprite once its eased radius drops below this. In sigma SIZE units (the
 *  same units `getNodeSize` returns), where the smallest real node is 4 and the biggest cluster
 *  node is 34 — 0.4 is comfortably sub-pixel. From the demo's EXIT_R. */
export const TRANSITION_EXIT_RADIUS = 0.4

/** BOTH SPATIAL SEARCHES OFF. Adoption (which exiting sprite is an entering one born on?) and the
 *  merge (which live sprite does an exiting one travel into?) are now answered by identity, in
 *  graph/genealogy.ts — the kernel seeds births at their true parent, and `successorOf` names the
 *  ghost's true successor. A radius of 0 disables each search EXACTLY rather than approximately:
 *  `nearestWithin` starts its scan at bestD2 = r² = 0 and requires a strictly smaller squared
 *  distance, so it can never match, whatever the geometry. Kept as named constants because "0" at
 *  these two call sites is a decision, not an absence. */
export const TRANSITION_ADOPT_RADIUS = 0
export const TRANSITION_MERGE_RADIUS = 0

/** How close every sprite's SIZE has to be to its target before the transition may end, in sigma
 *  size units. Position is no longer part of the end test at all (the kernel owns it, and it is
 *  continuous across the swap) — what is left is the grow-in and the shrink-out, and 0.05 of a
 *  radius is a twentieth of a pixel at the fit camera. */
export const TRANSITION_SIZE_EPSILON = 0.05

/** Hide a node whose eased size drops to this, rather than letting it be drawn tiny.
 *
 *  THE SIZE-0 TRAP: sigma's applyNodeDefaults runs `if (!data.size) data.size = 2` (sigma.ts:75),
 *  so a node the reducer hands back at size 0 is rewritten to a 2px dot — which is why every dead
 *  ghost used to leave a dot on screen for the rest of the transition. `hidden` is the honest
 *  channel: the node program skips a hidden item outright (rendering/node.ts:44-45), and the edge
 *  program skips any edge with a hidden endpoint (rendering/edge.ts:54-55), which takes the dead
 *  ghost's edges with it — intended, they lead nowhere. */
export const TRANSITION_HIDE_BELOW = 0.05

/** Safety net: end the transition unconditionally after this many frames (1.5s at 60fps). A ghost
 *  that somehow never dies would otherwise hold the union graph forever. Half of what it was: the
 *  transition no longer waits for the LAYOUT to settle, only for the ghosts to leave and the sizes
 *  to land, which is ~22 frames at ease 0.18. */
export const TRANSITION_MAX_FRAMES = 90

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
  /** Largest distance from a sprite's eased size to its target size, in sigma size units. */
  maxSizeDelta: number
}

/** Larger dimension of a bounding box — the world-unit scale of the pinned frame. */
export function bboxSpan(bbox: BBox | null): number {
  if (!bbox) return 0
  return Math.max(bbox.x[1] - bbox.x[0], bbox.y[1] - bbox.y[0])
}

/**
 * The reconcile knobs for a whole transition. Constant, unlike the frame-scaled radii they replace:
 * nothing here is a distance any more, so nothing here depends on how big the picture happens to be
 * or on where the pinned frame has eased to mid-flight.
 *
 * `successorOf` is the semantic merge (see the vendored keyedTween deviation): hand it the map of
 * exiting id -> incoming id from graph/genealogy.resolveDeaths, and every ghost travels into the
 * node that actually succeeds it — or fades in place, if nothing does.
 */
export function transitionOpts(successorOf?: ReconcileOpts['successorOf']): ReconcileOpts {
  return {
    ease: TRANSITION_EASE,
    adoptRadius: TRANSITION_ADOPT_RADIUS,
    mergeRadius: TRANSITION_MERGE_RADIUS,
    exitRadius: TRANSITION_EXIT_RADIUS,
    successorOf,
  }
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
 * The union edge list: every incoming link in its own order, then every outgoing link the incoming
 * picture does not already have.
 *
 * WHY OLD EDGES ARE IN THE UNION AT ALL. They were not, until this phase: a ghost trailing edges to
 * nodes that no longer exist reads as a glitch. But the alternative turned out to be worse — the
 * old edges all vanished on the FIRST frame of a swap while their endpoints were still visibly on
 * screen, and the new ones appeared at full strength while their endpoints were still mid-flight,
 * so the picture flickered its whole edge set twice per swap. Carrying both sets and fading between
 * them (see applyEdgeFrame) makes the swap continuous; an edge into a dead ghost disappears with
 * the ghost, because sigma skips any edge with a hidden endpoint.
 *
 * INCOMING LINKS ARE PASSED THROUGH VERBATIM, duplicates included: parallel edges with the same
 * label are legitimately distinct edges (the bundle builder gives them distinct keys), and dropping
 * one here would make it pop back into existence when the transition ends. Only the OUTGOING tail
 * is deduplicated, against the incoming set and against itself.
 */
export type EdgeLifecycle = 'both' | 'enter' | 'exit'

export interface UnionLinks {
  links: NormalizedGraphLink[]
  /** Parallel to `links`: which picture each one belongs to. */
  kinds: EdgeLifecycle[]
}

function linkKey(link: NormalizedGraphLink): string {
  return `${link.source}\t${link.target}\t${link.label}`
}

export function unionLinks(
  nextLinks: readonly NormalizedGraphLink[],
  outgoingLinks: readonly NormalizedGraphLink[],
): UnionLinks {
  const outgoingKeys = new Set(outgoingLinks.map(linkKey))
  const links: NormalizedGraphLink[] = []
  const kinds: EdgeLifecycle[] = []
  const incomingKeys = new Set<string>()

  for (const link of nextLinks) {
    const key = linkKey(link)
    incomingKeys.add(key)
    links.push(link)
    kinds.push(outgoingKeys.has(key) ? 'both' : 'enter')
  }
  const appended = new Set<string>()
  for (const link of outgoingLinks) {
    const key = linkKey(link)
    if (incomingKeys.has(key) || appended.has(key)) continue
    appended.add(key)
    links.push(link)
    kinds.push('exit')
  }
  return { links, kinds }
}

/** The mutable half of a sigma edge attribute object — what a transition frame is allowed to touch. */
export interface MutableEdgeStyle {
  color: string
  label: string
  forceLabel: boolean
}

/**
 * The edge half of a transition frame, written straight into the UNION graph's edge attribute
 * objects (IcebugSigmaGraph retains those by reference, so the next refresh reads them).
 *
 * `mix` is one shared 0 -> 1 progress value for the whole transition, not a per-edge EMA: every
 * edge on a given side starts at the same moment, so a per-edge channel would hold identical
 * numbers. Entering edges start AT the stage colour — indistinguishable from the background, so an
 * edge whose endpoints are still moving is not yet drawn as a line — and resolve to their own
 * colour; exiting edges do the reverse. An edge in BOTH pictures is not touched at all, which is
 * what keeps the unchanged part of the picture completely still.
 *
 * There is deliberately NO edgeReducer behind this: the reducer would visit edges in CSR order
 * (grouped by source node) and hand the edge palette its keys in a different order, which changes
 * which colour every edge label gets. Mutating the union's own throwaway attribute objects touches
 * nothing durable.
 */
export function applyEdgeFrame(
  attrs: readonly MutableEdgeStyle[],
  kinds: readonly EdgeLifecycle[],
  baseColors: readonly string[],
  stageColor: string,
  mix: number,
  /** The bounded (from, to, bucket) memo — see colorMix.createMixHexCache. Optional: without it
   *  every edge re-parses two hex strings and builds a third, every frame. */
  cache?: MixHexCache,
): void {
  const mixOf = cache ? cache.mix : mixHex
  for (let i = 0; i < attrs.length; i++) {
    const kind = kinds[i]
    if (kind === 'both') continue
    const attr = attrs[i]
    const base = baseColors[i] ?? attr.color
    if (kind === 'enter') {
      attr.color = mixOf(stageColor, base, mix)
      continue
    }
    attr.color = mixOf(base, stageColor, mix)
    // An edge on its way out keeps no label: the label is a claim about a relationship that is no
    // longer in the picture, and it would be drawn at full strength over the incoming one.
    attr.label = ''
    attr.forceLabel = false
  }
}

/** The shared transition progress, one EMA step. 0 at the seed frame, ~1 after ~22 frames. */
export function stepEdgeMix(mix: number): number {
  return mix + (1 - mix) * TRANSITION_EASE
}

/** One node whose COLOUR is in flight, and the two ends it is in flight between. */
export interface ColorFade {
  id: string
  from: string
  to: string
}

/**
 * The colour channel's endpoints for a swap.
 *
 * A newborn starts in its PARENT's colour and resolves to its own; a ghost ends in its SUCCESSOR's.
 * Both say the same thing the position channel says, in the one dimension position cannot: this
 * node came out of that one. Without it a drill from a cluster into its members is a burst of
 * children in six different colours out of one coloured disc — the colours are the only cue that
 * says which parent each child belongs to, and they arrive already wrong.
 *
 * A node whose counterpart has no colour (a picture that does not contain it) is left out: it keeps
 * its own colour throughout, which is the honest answer for a node that came from nowhere.
 */
export function buildColorFades(
  births: ReadonlyMap<string, string>,
  deaths: ReadonlyMap<string, string>,
  colorOf: (id: string) => string | undefined,
): ColorFade[] {
  const fades: ColorFade[] = []
  for (const [id, parentId] of births) {
    const from = colorOf(parentId)
    const to = colorOf(id)
    if (from === undefined || to === undefined || from === to) continue
    fades.push({ id, from, to })
  }
  for (const [id, successorId] of deaths) {
    const from = colorOf(id)
    const to = colorOf(successorId)
    if (from === undefined || to === undefined || from === to) continue
    fades.push({ id, from, to })
  }
  return fades
}

/**
 * The node-colour half of a transition frame, published into `colorById`, which the node reducer
 * consults ahead of the ordinary palette lookup. Same shared progress value as the edges: every
 * fade in a swap starts on the same frame, so one number describes all of them.
 */
export function applyColorFrame(
  fades: readonly ColorFade[],
  colorById: Map<string, string>,
  mix: number,
  cache?: MixHexCache,
): void {
  const mixOf = cache ? cache.mix : mixHex
  for (const fade of fades) colorById.set(fade.id, mixOf(fade.from, fade.to, mix))
}

/** One node of the INCOMING picture that was not in the outgoing one: a birth. */
export interface EnteringNode {
  id: string
  x: number
  y: number
}

/**
 * The seed frame's targets: every outgoing node at exactly the position and size it is drawn at,
 * plus every entering node at RADIUS 0.
 *
 * The outgoing half is what makes the first real transition frame see the true visual state (the
 * sprites that are exiting) rather than a resting layout. The entering half is the grow-in: the
 * vendored ENTER path births a sprite at its target radius — full size, no growth — so the only way
 * to make a birth grow from nothing without touching that path is to let it be BORN on a target of
 * radius 0 and let the ordinary ease carry it up to its real size from the next frame on.
 * Positions in the entering half are cosmetic (the layer never writes a live sprite's position back
 * — the kernel owns that), but they are the warm seed's own coordinates, so the sprite state is
 * consistent with what is being drawn.
 */
export function seedTargets(
  outgoing: readonly OutgoingNode[],
  entering: readonly EnteringNode[] = [],
): TweenTarget[] {
  const targets: TweenTarget[] = outgoing.map(item => ({
    key: item.node.id,
    x: item.x,
    y: item.y,
    radius: item.size,
    count: 1,
  }))
  for (const item of entering) {
    targets.push({ key: item.id, x: item.x, y: item.y, radius: 0, count: 1 })
  }
  return targets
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
 * One transition frame: reconcile the layer against this frame's targets (the LIVE kernel positions
 * and sizes of the incoming graph, re-read every frame because the new layout is still settling),
 * then publish the two channels this layer owns.
 *
 * POSITION is written for GHOSTS ONLY — the sprites this frame's targets did not name. Everything
 * else in the picture is in the kernel, and the frame loop has already written it from there; a
 * second write here would replace a live layout position with an eased one and put the lag back.
 *
 * SIZE is written for every sprite, into `sizeById`, which the node reducer consults ahead of
 * `getNodeSize`: that is what makes a birth grow in from nothing and a death visibly shrink away.
 * Every exiting id the layer has already dropped is pinned at 0 so it stays gone for the rest of
 * the transition rather than popping back to its resting size (the reducer turns a size that small
 * into `hidden` — see TRANSITION_HIDE_BELOW for why 0 alone is not enough).
 */
export function applyTweenFrame(
  layer: KeyedTweenLayer,
  targets: readonly TweenTarget[],
  opts: ReconcileOpts,
  attrsById: Map<string, MutablePosition>,
  sizeById: Map<string, number>,
  exitingIds: readonly string[],
): TweenFrameResult {
  layer.reconcile(targets, opts)

  let exitingRemaining = 0
  let maxSizeDelta = 0
  sizeById.clear()
  for (const sprite of layer.live) {
    sizeById.set(sprite.key, sprite.radius)
    const sizeDelta = Math.abs(sprite.targetRadius - sprite.radius)
    if (sizeDelta > maxSizeDelta) maxSizeDelta = sizeDelta
    if (sprite.seen) continue
    exitingRemaining += 1
    const attrs = attrsById.get(sprite.key)
    if (attrs) {
      attrs.x = sprite.x
      attrs.y = sprite.y
    }
  }
  for (const id of exitingIds) {
    if (!sizeById.has(id)) sizeById.set(id, 0)
  }

  return { exitingRemaining, maxSizeDelta }
}

/**
 * Is the transition over? Both halves have to hold: nothing is still travelling out, AND every size
 * has landed (a birth that is still growing in is still a transition). Position is deliberately not
 * part of this — the kernel owns it either way, so there is no ownership handover to wait for, and
 * waiting for a LAYOUT to settle is what used to keep the union graph on the renderer for seconds.
 * The frame cap is the safety net, not the normal exit.
 */
export function isTransitionDone(result: TweenFrameResult, frames: number): boolean {
  if (frames >= TRANSITION_MAX_FRAMES) return true
  return result.exitingRemaining === 0 && result.maxSizeDelta <= TRANSITION_SIZE_EPSILON
}
