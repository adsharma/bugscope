// THE ONE STYLING AUTHORITY (docs/sigma-ectomy-plan.md Part 3 + 4, E4 session 1).
//
// `createStyleResolver(deps)` extracts the CURRENT `nodeReducer` body (GraphView.tsx
// :1494-1546) into a closure factory, so the SAME resolver drives (a) the live sigma nodeReducer
// through E4 (re-pointed, behavior-identical — asserted by styleResolver.test.ts) and (b) the new
// display pipeline from E5. There is exactly one place that turns raw node attributes plus the
// live transition/band/focus channels into display attributes.
//
// WHAT THE RESOLVER RETURNS (the plan's list): x, y, size, color, label, hoverLabel, hidden,
// forceLabel, nodeType, isNewlyExpanded. The original reducer folded in `effectiveNodeSize` (the
// shared size authority — ALSO the CPU-picking path's), `nodeDisplayColor`, and `isExpanderNode`;
// all three live here now so nothing can disagree.
//
// MODULE RULE: this module imports only pure node-testable modules (lib/drillTransition's
// TRANSITION_HIDE_BELOW, graph/clusters' isExpanderNode) — deliberately NOT the React-bound
// ActiveTransition/ActiveBand types. The transition/band channels arrive instead as the resolved
// `colorOf`/`sizeOf` lookups, so the resolver never touches React nor the browser sigma root.
//
// The `resolve` object churn is intentional HERE (the sigma nodeReducer hands sigma a fresh object
// each refresh — that is the parity contract); the display pipeline uses `resolveInto` to write
// into a reusable record and stay zero-alloc per frame.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { isExpanderNode } from '../graph/clusters.ts'
import { TRANSITION_HIDE_BELOW } from '../lib/drillTransition.ts'
import type { GraphNode } from '../types/graph.ts'
import { NODE_DEFAULT_COLOR } from './settings.ts'

/** Expanders are the one node kind whose colour is not the palette's to decide; '#999' is what a
 *  node the current lookup cannot resolve falls back to (moved verbatim from GraphView). */
const EXPANDER_NODE_COLOR = '#f59e0b'
/** The unknown-node fallback — identical to the fork's defaultNodeColor (settings.ts:118) and to
 *  the app pin NODE_DEFAULT_COLOR. */
const UNKNOWN_NODE_COLOR = NODE_DEFAULT_COLOR

/** The colour a node is drawn in when nothing is fading it — nodeDisplayColor, moved verbatim
 *  from GraphView.tsx:175-177. */
function nodeDisplayColor(node: GraphNode, getNodeColor: (node: GraphNode) => string): string {
  return isExpanderNode(node) ? EXPANDER_NODE_COLOR : getNodeColor(node)
}

/** The EFFECTIVE DRAWN SIZE — the one authority both the resolver and the CPU picking path resolve
 *  through, moved verbatim from GraphView.tsx effectiveNodeSize (:409-418). `sizeOf` already
 *  folds the transition-then-band channel order; `graphNode` is the caller's already-resolved
 *  lookup. A value <= TRANSITION_HIDE_BELOW is drawn hidden. */
export function effectiveNodeSize(
  id: string,
  graphNode: GraphNode | undefined,
  sizeOf: (id: string) => number | undefined,
  getNodeSize: (node: GraphNode) => number,
): number {
  return sizeOf(id) ?? (graphNode ? getNodeSize(graphNode) : 1)
}

/** The live channels the resolver consults. All are functions/values supplied by the caller
 *  (GraphView, or the display pipeline in E5) so the resolver stays free of React state. */
export interface StyleResolverDeps {
  /** Resolve a node id to its GraphNode (the UNION graph's during a transition, the plain
   *  graph's otherwise). */
  lookupNode: (id: string) => GraphNode | undefined
  getNodeDisplayName: (node: GraphNode) => string
  getNodeSize: (node: GraphNode) => number
  getNodeColor: (node: GraphNode) => string
  /** Live colour channel override: transition colour else band colour, keyed by node id. */
  colorOf: (id: string) => string | undefined
  /** Live size channel override: transition size else band size, keyed by node id. */
  sizeOf: (id: string) => number | undefined
  /** A node whose label is FORCED on (the flex competition's choice, or an always-label). */
  hasForcedLabel: (id: string) => boolean
  /** Whether the node is one of the just-expanded ids (live). */
  isNewlyExpanded: (id: string) => boolean
  /** The focused node id, or null (live). */
  getFocusedNodeId: () => string | null
}

/** The resolved display attributes — the reducer's return shape. */
export interface ResolvedNodeDisplay {
  x: number
  y: number
  size: number
  color: string
  label: string
  hoverLabel: string
  hidden: boolean
  forceLabel: boolean
  nodeType: string
  isNewlyExpanded: boolean
}

/** The geometry/type the resolver needs from raw node data. */
export interface StyleResolverInput {
  id: string
  x: number
  y: number
  nodeType: string
}

export interface StyleResolver {
  /** Resolve to a FRESH object (sigma's nodeReducer contract — allocates). */
  resolve(input: StyleResolverInput): ResolvedNodeDisplay
  /** Resolve into `out` and return it (the pipeline's zero-alloc contract). */
  resolveInto(input: StyleResolverInput, out: ResolvedNodeDisplay): ResolvedNodeDisplay
  /** JUST the effective drawn size for a node id — the SIZE half of `resolve`, without the
   *  label/colour work or the object churn. The CPU picking path (GraphView's pickSizeOf)
   *  consumes this so there is exactly ONE size authority: the plan (Part 3) names a second
   *  copy of this rule the drift hazard that makes a node pick at a size it is not drawn at. */
  sizeOf(id: string): number
  /**
   * Drop the STATIC per-node memo (display name + base colour). See `createStyleResolver`: the
   * memo is validated against GraphNode object identity, so every data change invalidates itself;
   * this exists for the one thing identity cannot see — the display-name/colour FUNCTIONS changing
   * their minds about an unchanged node (a display-column pick, a palette or theme swap). The
   * app calls it from the style effect, whose dependency list is exactly those props.
   */
  resetStatics(): void
}

/** What is STATIC about a node for as long as its data and the styling functions hold still.
 *  Memoized per id and validated against the GraphNode object itself. */
interface NodeStatics {
  node: GraphNode
  displayName: string
  baseColor: string
}

/**
 * The resolver factory. `deps` members are read LIVE at every resolve (the caller's refs back
 * the lookups), so ONE resolver instance tracks every transition/band/focus change.
 *
 * THE STATIC/DYNAMIC SPLIT (the hot-path diet, T4). `resolveInto` runs for every node on every
 * rendered frame, and two of the things it computed were not per-frame facts at all:
 *
 *   * `getNodeDisplayName(node)` — a property lookup through `node.properties?.[column]` plus a
 *     `.trim()`, per node per frame, for a string that changes only when the data or the chosen
 *     display column does; and
 *   * `getNodeColor(node)` — which, in this app, BUILDS A TEMPLATE STRING (`${label}:${community}`)
 *     to key a palette map. Fifteen thousand string allocations per frame, which is one of the two
 *     things putting a Minor GC inside the frame on the flame chart.
 *
 * Both are now memoized per node id in `statics`, validated against the GraphNode OBJECT: a swap
 * hands over new node objects, so the memo invalidates itself with no epoch, no version counter
 * and nothing to keep in sync. `resetStatics()` covers the remaining case (the styling functions
 * themselves changing). What is left in the per-frame path is the genuinely dynamic overlay — the
 * transition/band size and colour channels, the label competition's verdict, focus — plus array
 * reads.
 *
 * THIS IS STILL THE ONE AUTHORITY. Nothing about WHAT a node looks like moved anywhere; the
 * ownership order (transition, then band, then the plateau lookup) is untouched. Only the question
 * "must this be recomputed?" got an answer.
 */
export function createStyleResolver(deps: StyleResolverDeps): StyleResolver {
  const statics = new Map<string, NodeStatics>()

  /** The memo, refreshed only when the id is new or its node object was replaced. */
  const staticsOf = (id: string, graphNode: GraphNode): NodeStatics => {
    const held = statics.get(id)
    if (held && held.node === graphNode) return held
    const next: NodeStatics = {
      node: graphNode,
      displayName: deps.getNodeDisplayName(graphNode),
      baseColor: nodeDisplayColor(graphNode, deps.getNodeColor),
    }
    statics.set(id, next)
    return next
  }

  // The shared per-node resolution — the nodeReducer body (GraphView.tsx:1516-1545).
  const resolve = (input: StyleResolverInput, out: ResolvedNodeDisplay): ResolvedNodeDisplay => {
    const { id, x, y, nodeType } = input
    const graphNode = deps.lookupNode(id)
    const nodeStatics = graphNode ? staticsOf(id, graphNode) : null
    const displayName = nodeStatics ? nodeStatics.displayName : ''
    // SIZE: the shared resolution (effectiveNodeSize — also the picking path's authority).
    const size = effectiveNodeSize(id, graphNode, deps.sizeOf, deps.getNodeSize)
    const hidden = size <= TRANSITION_HIDE_BELOW
    const newlyExpanded = deps.isNewlyExpanded(id)
    const labelled = Boolean(graphNode) && !hidden && (
      (graphNode !== undefined && isExpanderNode(graphNode))
      || newlyExpanded
      || deps.getFocusedNodeId() === id
      || deps.hasForcedLabel(id)
    )
    out.x = x
    out.y = y
    out.nodeType = nodeType
    out.size = size
    out.color = deps.colorOf(id) ?? (nodeStatics ? nodeStatics.baseColor : UNKNOWN_NODE_COLOR)
    out.label = labelled ? displayName : ''
    out.hoverLabel = displayName
    out.isNewlyExpanded = newlyExpanded
    out.hidden = hidden
    out.forceLabel = labelled
    return out
  }

  return {
    resolve(input) {
      return resolve(input, {} as ResolvedNodeDisplay)
    },
    resolveInto(input, out) {
      return resolve(input, out)
    },
    sizeOf(id) {
      return effectiveNodeSize(id, deps.lookupNode(id), deps.sizeOf, deps.getNodeSize)
    },
    resetStatics() {
      statics.clear()
    },
  }
}
