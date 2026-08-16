import type { GraphClusterLevel, NormalizedGraphData } from '../types/graph.ts'
import { getClusterNodeId, parseClusterNodeId, parseExpanderNodeId } from './clusters.ts'

// WHO CAME FROM WHOM. Every swap of the displayed graph replaces one node set with another, and the
// two questions the transition has to answer about that swap are identity questions, not spatial
// ones: which node is a newborn's PARENT (so the kernel can seed it there), and which node is a
// dying node's SUCCESSOR (so its ghost travels into it).
//
// The layer this replaces asked those questions with `nearestWithin` against the incoming layout's
// Halton lattice — two unrelated coordinate systems, so the answers were wrong roughly as often as
// they were right (measured on the clustered fixture: the level-0 -> leaf drill adopted 2 of 25
// nodes correctly). The hierarchy that produced both pictures already knows the true answer, and
// this module is that knowledge, extracted as pure lookups over the SOURCE graph plus its cluster
// levels — never over the displayed graphs, which is what makes it independent of which rung, drill
// path or expansion either side of the swap happens to be.
//
// THE ANCESTOR CHAIN, most specific first:
//   real node   -> [__cluster__:0:m0[i], __cluster__:1:m1[i], ...]   (its cluster at every level)
//   cluster L:c -> [the cluster at the next coarser level that contains it, ... and so on up]
//   expander    -> [the node it hangs off, ...that node's own chain]
//   anything else (unknown id, a node the source graph does not contain) -> []
// One chain answers both directions: a newborn's parent is the first ancestor that is on screen
// NOW, and a dying node's successor is the first ancestor that is on screen NEXT.
//
// R10 — WHY EXPANSION SWAPS ARE SAFE ACROSS A LEIDEN RENUMBER. The real backend re-runs clustering
// on every expansion, and Leiden is free to renumber every cluster: `__cluster__:0:3` before an
// expansion and after it are not the same set of nodes, so an ancestor match across an expansion
// would be a lie. On every PLATEAU it never happens, because expander nodes only appear where
// currentLevelNumber < 0 (buildClusterViewGraph), so both sides of an expansion swap are real node
// ids — which the backend does not renumber. The one residual case is an expansion clicked inside
// the LEAF BAND, whose fine half carries the expander while cluster discs are still on screen:
// there a renumbered cluster id can be matched across the swap. That degrades gracefully — a
// same-id cluster is treated as a survivor and holds its drawn position, and at worst a newborn is
// warm-seeded at a cluster that shifted meaning for one swap — and the next resting reading
// rebuilds the band from the new hierarchy. Cluster ids are otherwise only compared across
// drill/morph swaps, where the hierarchy is the same object on both sides.

export interface Genealogy {
  /** The node's ancestors, most specific first. Empty for an id the source graph does not place. */
  ancestorsOf(id: string): readonly string[]
}

/** The clicked expander and the nodes its expansion revealed: an identity link no hierarchy has. */
export interface BirthAnchor {
  id: string
  forIds: ReadonlySet<string>
}

/**
 * Cluster id -> the id of the cluster that contains it at the next coarser level.
 *
 * Derived from MEMBERSHIP rather than from `GraphCluster.parentClusterId`: membership is the same
 * array `buildClusterViewGraph` uses to decide what is in the picture, so a parent derived from it
 * can never disagree with what is on screen. `parentClusterId` is the fallback for a cluster with
 * no members in the membership array (the backend can emit one; the drill view would not show it).
 */
function buildClusterParents(levels: readonly GraphClusterLevel[]): Map<string, string> {
  const sorted = [...levels].sort((a, b) => a.level - b.level)
  const parents = new Map<string, string>()
  for (let i = 0; i + 1 < sorted.length; i++) {
    const child = sorted[i]
    const parent = sorted[i + 1]
    const count = Math.min(child.membership.length, parent.membership.length)
    for (let index = 0; index < count; index++) {
      const childCluster = child.membership[index]
      const parentCluster = parent.membership[index]
      if (childCluster === undefined || parentCluster === undefined) continue
      const key = getClusterNodeId(child.level, childCluster)
      if (!parents.has(key)) parents.set(key, getClusterNodeId(parent.level, parentCluster))
    }
    for (const cluster of child.clusters) {
      if (cluster.parentClusterId === undefined || cluster.parentClusterId === null) continue
      const key = getClusterNodeId(child.level, cluster.clusterId)
      if (!parents.has(key)) parents.set(key, getClusterNodeId(parent.level, cluster.parentClusterId))
    }
  }
  return parents
}

/**
 * The genealogy of ONE source graph. Built once per graph payload (App memoizes it) and consulted
 * by every swap that graph takes part in; the chains are cached on first ask, so a drill costs one
 * walk per node that actually changed.
 */
export function buildGenealogy(
  source: NormalizedGraphData,
  levels: readonly GraphClusterLevel[],
): Genealogy {
  const indexById = new Map<string, number>()
  source.nodes.forEach((node, index) => {
    if (!indexById.has(node.id)) indexById.set(node.id, index)
  })
  const sortedLevels = [...levels].sort((a, b) => a.level - b.level)
  const clusterParents = buildClusterParents(levels)
  const cache = new Map<string, readonly string[]>()

  const clusterChain = (clusterId: string): string[] => {
    const chain: string[] = []
    let current = clusterParents.get(clusterId)
    // A malformed hierarchy (a cycle) must not hang the frame: the chain can never be longer than
    // the number of levels, so stop there.
    while (current !== undefined && chain.length <= sortedLevels.length) {
      chain.push(current)
      current = clusterParents.get(current)
    }
    return chain
  }

  const compute = (id: string): readonly string[] => {
    const expander = parseExpanderNodeId(id)
    // An expander IS its parent node, one click away: the identity link beats any membership it
    // happens to carry (the backend puts expanders in their parent's clusters, so the two agree —
    // but the parent node itself is the more specific answer and belongs first).
    if (expander) return [expander.parentId, ...ancestorsOf(expander.parentId)]

    const cluster = parseClusterNodeId(id)
    if (cluster) return clusterChain(id)

    const index = indexById.get(id)
    if (index === undefined) return []
    const chain: string[] = []
    for (const level of sortedLevels) {
      const clusterId = level.membership[index]
      if (clusterId === undefined) continue
      chain.push(getClusterNodeId(level.level, clusterId))
    }
    return chain
  }

  const ancestorsOf = (id: string): readonly string[] => {
    const cached = cache.get(id)
    if (cached) return cached
    const chain = compute(id)
    cache.set(id, chain)
    return chain
  }

  return { ancestorsOf }
}

/** Outgoing/incoming expander ids, keyed by the node they hang off. */
function expandersByParent(ids: ReadonlySet<string>): Map<string, string> {
  const byParent = new Map<string, string>()
  for (const id of ids) {
    const parsed = parseExpanderNodeId(id)
    if (parsed && !byParent.has(parsed.parentId)) byParent.set(parsed.parentId, id)
  }
  return byParent
}

/**
 * Where each entering node is BORN: entering id -> the id of the outgoing node it comes out of.
 *
 * First match wins, and the order is "most certain first":
 *   1. EXPANDER FAMILY. The expander a click replaced and the one that takes its place name the
 *      same parent node with a different offset, so they are the same object as far as the eye is
 *      concerned even though the ids differ.
 *   2. THE ANCHOR. The nodes an expansion revealed have no ancestor in the outgoing picture at the
 *      leaf rung (their clusters are not drawn there) — but they do have the expander the user
 *      clicked, which is where the eye expects them to come from. Only for `anchor.forIds`, and
 *      only while the anchor itself is still on screen.
 *   3. THE HIERARCHY. The first ancestor that is in the outgoing picture. A multi-rung jump lands
 *      on whichever rung is actually drawn, because the chain is walked most-specific first.
 *   4. NOTHING. Absent from the result: a genuine enter, which keeps its own Halton slot and grows
 *      in place. This is the honest answer for the very first picture of a world.
 */
export function resolveBirths(
  entering: Iterable<string>,
  outgoing: ReadonlySet<string>,
  genealogy: Genealogy,
  anchor?: BirthAnchor | null,
): Map<string, string> {
  const byParent = expandersByParent(outgoing)
  const births = new Map<string, string>()
  const anchored = anchor && outgoing.has(anchor.id) ? anchor : null

  for (const id of entering) {
    const expander = parseExpanderNodeId(id)
    if (expander) {
      const family = byParent.get(expander.parentId)
      if (family) { births.set(id, family); continue }
    }
    if (anchored && anchored.forIds.has(id)) { births.set(id, anchored.id); continue }
    for (const ancestor of genealogy.ancestorsOf(id)) {
      if (outgoing.has(ancestor)) { births.set(id, ancestor); break }
    }
  }
  return births
}

/**
 * Where each exiting node GOES: exiting id -> the id of the incoming node its ghost travels into.
 *
 * The same chain read the other way, minus the anchor (an expansion kills nothing but the expander
 * itself, which rule 1 already covers). Rule 3 — no successor, so no travel — is the case the old
 * spatial merge could not express and got wrong every time: a cluster that is dying because the
 * user drilled INTO it has no successor at all, its children do. Such a parent must fade where it
 * stands and let the children burst out of it, not slide sideways into whichever child happens to
 * be nearest.
 */
export function resolveDeaths(
  exiting: Iterable<string>,
  incoming: ReadonlySet<string>,
  genealogy: Genealogy,
): Map<string, string> {
  const byParent = expandersByParent(incoming)
  const deaths = new Map<string, string>()

  for (const id of exiting) {
    const expander = parseExpanderNodeId(id)
    if (expander) {
      const family = byParent.get(expander.parentId)
      if (family) { deaths.set(id, family); continue }
    }
    for (const ancestor of genealogy.ancestorsOf(id)) {
      if (incoming.has(ancestor)) { deaths.set(id, ancestor); break }
    }
  }
  return deaths
}
