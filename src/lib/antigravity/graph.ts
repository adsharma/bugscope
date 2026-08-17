import type { GraphClusterLevel, GraphNode, NormalizedGraphData } from '../../types/graph.ts'
import {
  buildClusterLevelGraph, getClusterNodeId, getCoarsestClusterLevel, isExpanderNode,
  parseClusterNodeId,
} from '../../graph/clusters.ts'
import { buildGraphCsr } from '../../graph/csr.ts'
import {
  buildParentOrbit, createNodeSizer, orbitCapacity, rankChildren, resolveOrbitHost,
  type CapacityLevers, type OrbitRank, type ParentOrbit,
} from './orbit.ts'

// THE GRAPH ANTIGRAVITY MODE SIMULATES — every body that could be disclosed, present from the
// start.
//
// Ordinary drilling swaps one node set for another and spends its whole budget hiding the seam.
// This mode has no seam to hide, because nothing is ever born: the children of every DISPLAYED
// body are already in the kernel as DORMANT bodies, and disclosure is a continuous parameter that
// grows them (q ⇒ collideMul ⇒ size ⇒ visible, pickable, colliding — see field.ts). A dormant body
// costs one kernel slot and, at q = 0, claims no space and repels nobody.
//
// The seed is the COARSEST cluster level — `buildClusterLevelGraph` at that level, node for node,
// so the picture antigravity mode opens on is exactly the picture the ladder already shows. What
// this adds is the layer beneath it.
//
// GROWTH IS MONOTONE. Committing a parent only ever ADDS: its children become displayed, and their
// children spawn dormant beneath them. Nothing is removed, ever — because a body that leaves the
// kernel takes its position with it, and the whole premise here is that the picture never teleports.
// Bounding the total (a budget, a prune of long-collapsed subtrees) is a real concern and a
// deliberately separate one; this module's contract is "spawning is monotone", and a pruner has to
// be written against that rather than inside it.
//
// EDGES: FRONTIER-TO-FRONTIER ONLY (v1). The graph carries exactly the seed level's aggregate
// edges. Disclosed children carry none, and no edge ever touches a dormant node. Three reasons,
// all of which have to be answered before this changes:
//   1. THE STRAY-LINE PROBLEM. An edge from a disclosed child to some far-off frontier cluster is a
//      line that crosses two rings on its way. The eye reads crossing lines as structure, and this
//      structure is not the one the rings are drawing.
//   2. applyLink FIGHTS THE RING. A link spring pulls a child toward its neighbour; applyRadial
//      pulls it toward its slot. At any strength where the edges are legible the ring stops being
//      a ring, and the containment reading — the entire point — is gone.
//   3. CONTAINMENT, NOT ADJACENCY. In-mode, hierarchy IS the picture: what contains what, drawn as
//      rings. Adjacency is a second encoding competing for the same pixels, and the frontier's own
//      aggregate edges are as much of it as one picture can carry.

/** The label stamped on a remainder body — also its capacity-override key. */
export const MORE_NODE_LABEL = 'More'

export interface AntigravityFrontierState {
  /**
   * Hosts that have COMMITTED (q = 1) and therefore display their children. Real node ids and
   * `__more__:` page ids alike. Everything reachable through committed hosts is displayed; the
   * children of every displayed body are spawned dormant beneath it.
   */
  committed: ReadonlySet<string>
  /** Ring capacity levers, keyed by the node `label` vocabulary. */
  capacity?: CapacityLevers
  /** Area-packing gap. */
  pad?: number
  /** Levels below a node that contribute to its packed size. */
  depth?: number
  /** What earns a seat when a parent has more children than a ring holds. */
  rank?: OrbitRank
}

export interface AntigravityGraph {
  /** The whole picture: frontier + every spawned body, with the frontier's aggregate edges. */
  graph: NormalizedGraphData
  /**
   * Bodies present in the kernel but not displayed. At EXACTLY q = 0 the size channel writes 0, which
   * the style resolver draws hidden and the pick mirror therefore never hits — but this set is a
   * STRUCTURAL statement, not a picking one: the moment a host is peeked its dormant seats have a
   * small nonzero q and are drawn, hittable bodies again (see mode.ts writeAntigravitySizes).
   */
  dormantIds: Set<string>
  /** Displayed bodies that HAVE a ring to fan — the legal wheel targets. */
  candidateIds: Set<string>
  /**
   * Every ring in the picture, ready for field.ts. Handed back rather than recomputed because the
   * ranking, capacity and packing that produced them are exactly what the field needs.
   */
  orbits: ParentOrbit[]
  /** The memoized packed sizer these orbits were built with. */
  sizeOf: (id: string) => number
  /** The hierarchy walk, exposed so a caller can ask the same question without rebuilding it. */
  childrenOf: (id: string) => readonly string[]
}

/**
 * WHO CONTAINS WHOM, over the source graph and its cluster levels.
 *
 * Derived from MEMBERSHIP, exactly like graph/genealogy.ts's `buildClusterParents`, and for the
 * same reason: membership is the array the cluster views are built from, so a parent derived from
 * it can never disagree with what is on screen.
 *
 *   `__cluster__:{L}:{c}` with L > 0 → the level L−1 clusters whose members sit in c
 *   `__cluster__:0:{c}`              → the real member nodes
 *   a real node                      → nothing
 *   a `__more__:` page               → nothing (its seats come from PAGING its parent's ranking,
 *                                      not from the hierarchy — see buildParentOrbit)
 *
 * Every child list is sorted by id, so the walk is deterministic whatever order membership happens
 * to be in.
 */
export function buildFrontierChildren(
  source: NormalizedGraphData,
  levels: readonly GraphClusterLevel[],
): (id: string) => readonly string[] {
  const sorted = [...levels].sort((a, b) => a.level - b.level)
  const children = new Map<string, Set<string>>()
  // Expanders are a different mechanism entirely (a click that fetches more of the source graph);
  // they are not members of anything, and the cluster views already skip them.
  const skip = source.nodes.map(node => isExpanderNode(node))

  const add = (parent: string, child: string) => {
    const set = children.get(parent)
    if (set) set.add(child)
    else children.set(parent, new Set([child]))
  }

  const finest = sorted[0]
  if (finest) {
    source.nodes.forEach((node, index) => {
      if (skip[index]) return
      const cluster = finest.membership[index]
      if (cluster === undefined) return
      add(getClusterNodeId(finest.level, cluster), node.id)
    })
  }

  for (let i = 0; i + 1 < sorted.length; i++) {
    const child = sorted[i], parent = sorted[i + 1]
    const count = Math.min(child.membership.length, parent.membership.length)
    for (let index = 0; index < count; index++) {
      if (skip[index]) continue
      const childCluster = child.membership[index]
      const parentCluster = parent.membership[index]
      if (childCluster === undefined || parentCluster === undefined) continue
      add(getClusterNodeId(parent.level, parentCluster), getClusterNodeId(child.level, childCluster))
    }
  }

  const frozen = new Map<string, readonly string[]>()
  for (const [parent, set] of children) frozen.set(parent, [...set].sort())
  const EMPTY: readonly string[] = []
  return (id: string) => frozen.get(id) ?? EMPTY
}

/**
 * The whole in-mode picture for one frontier state.
 *
 * Breadth-first from the coarsest level: every displayed body gets a ring (one page of its parent's
 * ranking, remainder included), the seats of a COMMITTED host are displayed and walked in turn, and
 * the seats of an uncommitted one are spawned dormant and not descended into. A body with no
 * children gets no ring and is not a candidate.
 */
export function buildAntigravityGraph(
  source: NormalizedGraphData,
  levels: readonly GraphClusterLevel[],
  state: AntigravityFrontierState,
): AntigravityGraph {
  const childrenOf = buildFrontierChildren(source, levels)
  const sizeOf = createNodeSizer(childrenOf, { pad: state.pad, depth: state.depth })
  const coarsest = getCoarsestClusterLevel([...levels])
  const frontier = coarsest
    ? buildClusterLevelGraph(source, [...levels], coarsest.level)
    : source

  const nodes: GraphNode[] = [...frontier.nodes]
  const links = frontier.links.map(link => ({ ...link }))
  const dormantIds = new Set<string>()
  const candidateIds = new Set<string>()
  const orbits: ParentOrbit[] = []
  const seen = new Set(nodes.map(node => node.id))
  const labels = new Map(nodes.map(node => [node.id, node.label]))
  const context = buildNodeContext(source, levels)

  const queue: string[] = nodes.map(node => node.id)
  for (let head = 0; head < queue.length; head++) {
    const hostId = queue[head]
    const { parentId, page } = resolveOrbitHost(hostId)
    const ranking = rankChildren(childrenOf(parentId), { sizeOf, rank: state.rank })
    if (ranking.length === 0) continue
    const orbit = buildParentOrbit({
      parentId,
      ranking,
      sizeOf,
      capacity: orbitCapacity(labels.get(parentId), state.capacity),
      pad: state.pad,
      page,
    })
    if (orbit.seats.length === 0) continue
    orbits.push(orbit)
    candidateIds.add(hostId)
    const committed = state.committed.has(hostId)
    for (const seat of orbit.seats) {
      if (!seen.has(seat.id)) {
        const node = context.nodeFor(seat.id, orbit.remainderCount)
        nodes.push(node)
        labels.set(seat.id, node.label)
        seen.add(seat.id)
      }
      if (committed) queue.push(seat.id)
      else dormantIds.add(seat.id)
    }
  }

  return {
    graph: {
      nodes,
      links,
      csr: buildGraphCsr({ nodes, links }),
      clusterLevels: source.clusterLevels,
      clusterDebug: source.clusterDebug,
    },
    dormantIds,
    candidateIds,
    orbits,
    sizeOf,
    childrenOf,
  }
}

interface NodeContext {
  nodeFor(id: string, remainderCount: number): GraphNode
}

/**
 * Node RECORDS for spawned bodies. Cluster bodies are stamped the way buildClusterViewGraph stamps
 * them (same name/label/colorKey vocabulary, so nothing downstream has to learn a second one); real
 * nodes come through with their level-0 cluster stamped on, exactly as the leaf view does; a
 * `__more__:` body is synthetic and says so.
 */
function buildNodeContext(source: NormalizedGraphData, levels: readonly GraphClusterLevel[]): NodeContext {
  const sorted = [...levels].sort((a, b) => a.level - b.level)
  const coarsest = sorted[sorted.length - 1]
  const byLevel = new Map(sorted.map(level => [level.level, level]))
  const sourceIndexById = new Map(source.nodes.map((node, index) => [node.id, index]))
  const finest = sorted[0]
  const memberCounts = new Map<string, number>()
  for (const level of sorted) {
    level.membership.forEach(cluster => {
      const key = getClusterNodeId(level.level, cluster)
      memberCounts.set(key, (memberCounts.get(key) ?? 0) + 1)
    })
  }

  return {
    nodeFor(id: string, remainderCount: number): GraphNode {
      const cluster = parseClusterNodeId(id)
      if (cluster) {
        const level = byLevel.get(cluster.level)
        const record = level?.clusters.find(item => item.clusterId === cluster.clusterId)
        return {
          id,
          name: record?.label || `Cluster ${cluster.clusterId}`,
          label: coarsest && cluster.level === coarsest.level ? 'Cluster' : `Cluster L${cluster.level}`,
          community: cluster.clusterId,
          colorKey: `cluster:${cluster.level}:${cluster.clusterId}`,
          expansionKind: 'cluster',
          hiddenCount: memberCounts.get(id) ?? record?.size ?? 0,
        }
      }
      const index = sourceIndexById.get(id)
      if (index !== undefined) {
        const real = source.nodes[index]
        const community = finest?.membership[index]
        return community === undefined
          ? real
          : { ...real, community, colorKey: `cluster:0:${community}` }
      }
      // The remainder: a body that stands for what did not fit, sized (in orbit.ts) as the pack of
      // exactly those contents.
      return {
        id,
        name: `+${remainderCount} more`,
        label: MORE_NODE_LABEL,
        hiddenCount: remainderCount,
      }
    },
  }
}
