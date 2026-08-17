// THE NODE-SIZE AUTHORITY — how big a body is drawn before any per-frame channel (a transition
// tween, a band's marriage lerp, antigravity's collideRadius·collideMul) overrides it. Extracted
// from App.tsx's `getNodeSize` so the formula and its five constants are one pure, node-testable
// unit, and so leverSchema.ts's DISPLAY_LEVER_SCHEMA can cite this module as its authority — the
// same relationship ANTIGRAVITY_LEVER_DEFAULTS has with mode.ts and LABEL_FLEX_LEVER_DEFAULTS has
// with labelFlex.ts.
//
// TWO SHAPES, ONE LEVER BAG. A real (or expander) node's size rides its DEGREE, linearly, between a
// floor and floor+range; a cluster node's size rides the SQRT of how many members it hides, capped
// — sqrt because member count grows faster than legible disc area should, and the cap keeps a
// thousand-member root cluster from swallowing the screen.
//
// SAFE TO TURN. Every constant here is a pure visual scale with no invariant elsewhere in the app
// depending on its exact value. TRANSITION_EXIT_RADIUS/TRANSITION_HIDE_BELOW's own comments
// (lib/drillTransition.ts) cite "the smallest real node is 4 and the biggest cluster node is 34" as
// the WORKED EXAMPLE that motivated their own thresholds (0.4, 0.05) — not a contract on this
// formula. Both thresholds stay comfortably sub-pixel against any honest setting of the ranges
// below (the floor of `nodeSizeMin` is 1, the ceiling of `clusterSizeCap` is 80).

export const NODE_SIZE_MIN_DEFAULT = 4
export const NODE_SIZE_RANGE_DEFAULT = 12
export const CLUSTER_SIZE_BASE_DEFAULT = 5
export const CLUSTER_SIZE_SCALE_DEFAULT = 3
export const CLUSTER_SIZE_CAP_DEFAULT = 34

export interface NodeSizeLevers {
  /** Floor of a real node's drawn radius — degree 0 lands exactly here. */
  nodeSizeMin: number
  /** How much a real node's radius grows from the floor as its degree approaches the view's max. */
  nodeSizeRange: number
  /** Floor of a cluster node's drawn radius — a cluster hiding one member lands exactly here. */
  clusterSizeBase: number
  /** How hard `sqrt(hiddenCount)` scales the cluster's radius past its base. */
  clusterSizeScale: number
  /** Ceiling: a cluster's radius never exceeds this, however many members it hides. */
  clusterSizeCap: number
}

export const NODE_SIZE_LEVER_DEFAULTS: NodeSizeLevers = {
  nodeSizeMin: NODE_SIZE_MIN_DEFAULT,
  nodeSizeRange: NODE_SIZE_RANGE_DEFAULT,
  clusterSizeBase: CLUSTER_SIZE_BASE_DEFAULT,
  clusterSizeScale: CLUSTER_SIZE_SCALE_DEFAULT,
  clusterSizeCap: CLUSTER_SIZE_CAP_DEFAULT,
}

/**
 * A real (or expander) node's size: degree, linearly, between `nodeSizeMin` and
 * `nodeSizeMin + nodeSizeRange`. `maxDegree` is the view's own normalizer (App's plateau scan,
 * floored at 1 there); guarded here too so a degenerate caller floors every node instead of
 * dividing by zero.
 */
export function realNodeSize(degree: number, maxDegree: number, levers: NodeSizeLevers = NODE_SIZE_LEVER_DEFAULTS): number {
  const denom = maxDegree > 0 ? maxDegree : 1
  return levers.nodeSizeMin + (degree / denom) * levers.nodeSizeRange
}

/** A cluster node's size: `clusterSizeBase + sqrt(hiddenCount) * clusterSizeScale`, capped at
 *  `clusterSizeCap`. `hiddenCount || 1` keeps a cluster reporting zero members from sizing to the
 *  base's sqrt(0) rather than the intended sqrt(1). */
export function clusterNodeSize(
  hiddenCount: number | undefined,
  levers: NodeSizeLevers = NODE_SIZE_LEVER_DEFAULTS,
): number {
  return Math.min(levers.clusterSizeCap, levers.clusterSizeBase + Math.sqrt(hiddenCount || 1) * levers.clusterSizeScale)
}
