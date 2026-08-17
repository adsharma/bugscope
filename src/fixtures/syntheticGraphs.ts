// Deterministic synthetic graph ladder — the "scale" half of the fixtures.
//
// src/fixtures/graphFixtures.ts hand-writes 25 nodes so characterization tests can
// reason about every one of them. This module does the opposite job: it *generates*
// graphs big enough to feel the renderer (500 / 5,000 / 15,000 / 50,000 nodes), in the
// exact shape the Rust backend serializes, so browser fixture mode can put scale behind
// the database picker.
//
// Contracts this file honours (see src/graph/clusters.ts and src/types/graph.ts):
//   - `clusterLevels[].membership` is POSITIONAL over ALL of `nodes`, expander included
//   - level 0 is the finest level, the highest level number is the coarsest
//   - only non-top levels carry `parentClusterId`
//   - `cluster.size` is the DECLARED member count (what the backend computed);
//     the live count is recomputed downstream as `hiddenCount`
//   - expander ids are `__expand__:node:{parentId}:{offset}`
//   - node ids are `t{tableId}:{rowid}` — the `t` prefix is deliberate: it keeps the
//     synthetic ids from ever colliding with the small fixture's `{tableId}:{rowid}`
//     ids (`1:0`, `9:12`, ...) if the two ever meet in one test.
//
// Randomness comes from the vendored PCG (src/lib/sage/force/core/prng.ts) seeded
// from the options: no Math.random, no Date.now, same bytes every call.
//
// Cost is O(nodes + edges): every node and every edge is touched a constant number
// of times, and the only unbounded loops are bounded retries (MAX_ENDPOINT_RETRIES).

import type {
  GraphCluster,
  GraphClusterDebug,
  GraphClusterLevel,
  GraphData,
  GraphNode,
  NormalizedGraphLink,
} from '../types/graph.ts'
import { buildGraphCsr } from '../graph/csr.ts'
import { makePCG } from '../lib/sage/force/core/prng.ts'

export type SyntheticGraphPreset = 'medium' | 'large' | 'thicc' | 'massive'

export interface SyntheticGraphOptions {
  /** PCG seed. Same seed + same knobs => byte-identical graph. */
  seed?: number
  /** Real nodes to generate. The expander, if any, is appended on top of this. */
  nodeCount?: number
  /** Coarse communities (cluster level 1). */
  level1ClusterCount?: number
  /** Fine communities (cluster level 0). Must be >= level1ClusterCount. */
  level0ClusterCount?: number
  /** Preferential-attachment edges each node draws inside its own level-0 cluster. */
  intraL0Attachments?: number
  /** Edges per node wired between sibling level-0 clusters under one level-1 parent. */
  crossL0EdgesPerNode?: number
  /** Edges per node wired between different level-1 communities. */
  crossL1EdgesPerNode?: number
  /**
   * Hidden-neighbor count for the single expander node. 0 means no expander at all,
   * which is what every rung above medium wants: with no expander the UI can never
   * reach `expand_node` (useGraphData only fires it for `expansionKind === 'node'`).
   */
  expanderHiddenCount?: number
}

type ResolvedOptions = Required<SyntheticGraphOptions>

/**
 * The ladder. Shapes are tuned to stay believable rather than round: cluster sizes
 * are drawn with a skew so a couple of communities dominate, the way real Leiden
 * output does.
 */
export const SYNTHETIC_GRAPH_PRESETS: Record<SyntheticGraphPreset, ResolvedOptions> = {
  medium: {
    seed: 0x6d3d,
    nodeCount: 500,
    level1ClusterCount: 6,
    level0ClusterCount: 20,
    intraL0Attachments: 2,
    crossL0EdgesPerNode: 0.6,
    crossL1EdgesPerNode: 0.12,
    expanderHiddenCount: 12,
  },
  large: {
    seed: 0x1a26,
    nodeCount: 5_000,
    level1ClusterCount: 10,
    level0ClusterCount: 50,
    intraL0Attachments: 2,
    crossL0EdgesPerNode: 0.7,
    crossL1EdgesPerNode: 0.15,
    expanderHiddenCount: 0,
  },
  // Between large and massive, both in node count and in shape: the counts sit on
  // the line the two neighbours draw, so the ladder's edges-per-node and
  // nodes-per-community stay flat as you climb.
  thicc: {
    seed: 0x5448,
    nodeCount: 15_000,
    level1ClusterCount: 13,
    level0ClusterCount: 80,
    intraL0Attachments: 2,
    crossL0EdgesPerNode: 0.75,
    crossL1EdgesPerNode: 0.17,
    expanderHiddenCount: 0,
  },
  massive: {
    seed: 0x4d55,
    nodeCount: 50_000,
    level1ClusterCount: 16,
    level0ClusterCount: 120,
    intraL0Attachments: 2,
    crossL0EdgesPerNode: 0.8,
    crossL1EdgesPerNode: 0.2,
    expanderHiddenCount: 0,
  },
}

/** Smallest level-0 community we will emit. Below ~4 the drill view has nothing to show. */
const MIN_LEVEL_0_SIZE = 4

/** Smallest number of level-0 children a level-1 community may own: a drill into a
 *  singleton parent shows exactly one node, which is a dead end for browsing. */
const MIN_LEVEL_1_CHILDREN = 2

/** Give up on a cross-cluster edge after this many endpoint draws, keeping the loop O(1). */
const MAX_ENDPOINT_RETRIES = 6

/** Share of intra-community attachments that follow degree (the rest are uniform). */
const PREFERENTIAL_SHARE = 0.85

interface TableSpec {
  tableId: number
  /** GraphNode.label — the table name, exactly like the Rust backend sends it. */
  label: string
  /** Lowercase noun used to build node names. */
  noun: string
  nameKey: string
  keyA: string
  valuesA: string[]
  keyB: string
  valuesB: string[]
}

/**
 * Four synthetic tables. Table ids start at 11 so they never overlap the small
 * fixture's 1/2/3/9, and the property values are drawn from fixed pools so 50,000
 * nodes share a handful of interned strings instead of allocating their own.
 */
const TABLES: TableSpec[] = [
  {
    tableId: 11,
    label: 'Issue',
    noun: 'issue',
    nameKey: 'title',
    keyA: 'status',
    valuesA: ['open', 'triaged', 'in-review', 'closed'],
    keyB: 'priority',
    valuesB: ['P0', 'P1', 'P2', 'P3'],
  },
  {
    tableId: 12,
    label: 'Module',
    noun: 'module',
    nameKey: 'name',
    keyA: 'language',
    valuesA: ['rust', 'typescript', 'go', 'zig'],
    keyB: 'owner',
    valuesB: ['core', 'platform', 'graphics', 'infra'],
  },
  {
    tableId: 13,
    label: 'Contributor',
    noun: 'contributor',
    nameKey: 'full_name',
    keyA: 'team',
    valuesA: ['core', 'platform', 'graphics', 'infra'],
    keyB: 'role',
    valuesB: ['maintainer', 'reviewer', 'triager', 'author'],
  },
  {
    tableId: 14,
    label: 'Release',
    noun: 'release',
    nameKey: 'name',
    keyA: 'channel',
    valuesA: ['stable', 'beta', 'nightly'],
    keyB: 'stage',
    valuesB: ['planned', 'frozen', 'shipped'],
  },
]

/** Relation vocabulary — six strings, so aggregate edge labels really do collapse. */
const RELATIONS = [
  'DUPLICATE_OF',
  'DEPENDS_ON',
  'AFFECTS',
  'BLOCKS',
  'OWNED_BY',
  'REPORTED',
]

/** Community flavour words. Node names and cluster labels both draw from these. */
const COMMUNITY_WORDS = [
  'Amber', 'Basalt', 'Cinder', 'Driftwood', 'Ember', 'Fathom',
  'Granite', 'Harrow', 'Indigo', 'Juniper', 'Kestrel', 'Lantern',
  'Marrow', 'Nimbus', 'Obsidian', 'Pumice', 'Quarry', 'Riptide',
  'Solstice', 'Thicket', 'Umber', 'Vellum', 'Willow', 'Zephyr',
]

const LEVEL_0_NOUNS = ['cohort', 'pocket', 'thread', 'ring', 'seam', 'cluster of work']
const LEVEL_1_NOUNS = ['region', 'territory', 'continent', 'basin']

function resolveOptions(preset: SyntheticGraphPreset | SyntheticGraphOptions): ResolvedOptions {
  if (typeof preset === 'string') {
    const resolved = SYNTHETIC_GRAPH_PRESETS[preset]
    if (!resolved) throw new Error(`Unknown synthetic graph preset "${preset}".`)
    return { ...resolved }
  }
  return { ...SYNTHETIC_GRAPH_PRESETS.medium, ...preset }
}

function assertOptions(options: ResolvedOptions) {
  if (
    options.level1ClusterCount < 1
    || options.level0ClusterCount < options.level1ClusterCount * MIN_LEVEL_1_CHILDREN
  ) {
    throw new Error(
      `Synthetic graph needs level0ClusterCount (${options.level0ClusterCount}) >= ${MIN_LEVEL_1_CHILDREN} x level1ClusterCount (${options.level1ClusterCount}), and at least one level-1 cluster.`,
    )
  }
  if (options.nodeCount < options.level0ClusterCount * MIN_LEVEL_0_SIZE) {
    throw new Error(
      `Synthetic graph needs at least ${options.level0ClusterCount * MIN_LEVEL_0_SIZE} nodes for ${options.level0ClusterCount} level-0 clusters, got ${options.nodeCount}.`,
    )
  }
}

/**
 * Split `total` into `bucketCount` skewed buckets, each at least `minimum`, summing
 * to exactly `total`. The square on float01 is what produces a handful of dominant
 * communities and a long tail of small ones.
 */
function allocateSizes(random: () => number, total: number, bucketCount: number, minimum: number): number[] {
  const weights: number[] = []
  let weightSum = 0
  for (let index = 0; index < bucketCount; index += 1) {
    const weight = 0.3 + random() ** 2 * 2.2
    weights.push(weight)
    weightSum += weight
  }

  const spare = total - minimum * bucketCount
  const sizes = weights.map(weight => minimum + Math.floor((weight / weightSum) * spare))
  let assigned = sizes.reduce((sum, size) => sum + size, 0)

  // Hand the rounding remainder out one at a time, largest bucket first, so the
  // result is exact without ever dropping a bucket below `minimum`.
  const order = sizes
    .map((size, index) => ({ size, index }))
    .sort((a, b) => b.size - a.size || a.index - b.index)
    .map(entry => entry.index)

  let cursor = 0
  while (assigned !== total) {
    const index = order[cursor % order.length]
    if (assigned < total) {
      sizes[index] += 1
      assigned += 1
    } else if (sizes[index] > minimum) {
      sizes[index] -= 1
      assigned -= 1
    }
    cursor += 1
  }

  return sizes
}

/** Deterministic Fisher-Yates. Interleaves community membership across node order. */
function shuffleInPlace(values: number[], randomInt: (bound: number) => number) {
  for (let index = values.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1)
    const held = values[index]
    values[index] = values[swap]
    values[swap] = held
  }
}

function countMembers(membership: number[], clusterCount: number): number[] {
  const counts = new Array<number>(clusterCount).fill(0)
  membership.forEach(clusterId => {
    counts[clusterId] += 1
  })
  return counts
}

/**
 * A deterministic hierarchical planted-partition graph: two cluster levels, dense-ish
 * level-0 communities, sparser sibling traffic inside a level-1 parent, and a thin
 * cross-level-1 tier. Intra-community wiring is preferential-attachment, so degree
 * has a real tail for size/label pressure to work against.
 */
export function buildSyntheticGraphFixture(preset: SyntheticGraphPreset | SyntheticGraphOptions): GraphData {
  const options = resolveOptions(preset)
  assertOptions(options)

  const pcg = makePCG(options.seed)
  const random = pcg.float01
  const randomInt = (bound: number) => Math.min(bound - 1, Math.floor(random() * bound))

  const nodeCount = options.nodeCount

  // --- hierarchy: level-0 sizes, then which level-1 parent each level-0 belongs to ---
  const level0Sizes = allocateSizes(random, nodeCount, options.level0ClusterCount, MIN_LEVEL_0_SIZE)
  const childrenPerLevel1 = allocateSizes(
    random,
    options.level0ClusterCount,
    options.level1ClusterCount,
    MIN_LEVEL_1_CHILDREN,
  )

  const parentOfLevel0: number[] = []
  childrenPerLevel1.forEach((children, level1Id) => {
    for (let child = 0; child < children; child += 1) parentOfLevel0.push(level1Id)
  })

  // --- membership: blocks, then shuffled, so cluster ids are interleaved across
  // node order exactly like real backend output (never a sorted run) ---
  const membership0 = new Array<number>(nodeCount)
  let cursor = 0
  level0Sizes.forEach((size, clusterId) => {
    for (let member = 0; member < size; member += 1) {
      membership0[cursor] = clusterId
      cursor += 1
    }
  })
  shuffleInPlace(membership0, randomInt)

  const membership1 = membership0.map(clusterId => parentOfLevel0[clusterId])

  const membersByLevel0: number[][] = Array.from({ length: options.level0ClusterCount }, () => [])
  const membersByLevel1: number[][] = Array.from({ length: options.level1ClusterCount }, () => [])
  for (let index = 0; index < nodeCount; index += 1) {
    membersByLevel0[membership0[index]].push(index)
    membersByLevel1[membership1[index]].push(index)
  }

  // --- nodes ---
  const nodes: GraphNode[] = new Array<GraphNode>(nodeCount)
  const rowidByTable = new Array<number>(TABLES.length).fill(0)
  for (let index = 0; index < nodeCount; index += 1) {
    // Communities correlate with entity type without being pure: one dominant table
    // per level-1 community, with a quarter of the nodes drawn from anywhere.
    const level1Id = membership1[index]
    const table = random() < 0.75
      ? TABLES[level1Id % TABLES.length]
      : TABLES[randomInt(TABLES.length)]
    const tableSlot = TABLES.indexOf(table)
    const rowid = rowidByTable[tableSlot]
    rowidByTable[tableSlot] += 1

    const name = `${COMMUNITY_WORDS[membership0[index] % COMMUNITY_WORDS.length]} ${table.noun} ${rowid}`
    nodes[index] = {
      id: `t${table.tableId}:${rowid}`,
      name,
      label: table.label,
      tableId: table.tableId,
      rowid,
      community: membership0[index],
      properties: {
        [table.nameKey]: name,
        [table.keyA]: table.valuesA[randomInt(table.valuesA.length)],
        [table.keyB]: table.valuesB[randomInt(table.valuesB.length)],
      },
    }
  }

  // --- links ---
  const links: NormalizedGraphLink[] = []
  const degrees = new Array<number>(nodeCount).fill(0)
  const seenEdges = new Set<number>()
  // Every endpoint of every edge, so drawing from here is drawing proportional to
  // degree — the preferential-attachment pool.
  const endpointPool: number[] = []

  const edgeKey = (a: number, b: number) => (a < b ? a * nodeCount + b : b * nodeCount + a)

  function addLink(source: number, target: number, relationOffset: number): boolean {
    if (source === target) return false
    const key = edgeKey(source, target)
    if (seenEdges.has(key)) return false
    seenEdges.add(key)
    links.push({
      source: nodes[source].id,
      target: nodes[target].id,
      label: RELATIONS[(relationOffset + randomInt(3)) % RELATIONS.length],
    })
    degrees[source] += 1
    degrees[target] += 1
    endpointPool.push(source, target)
    return true
  }

  // Tier 1 — inside each level-0 community: preferential attachment over the members
  // already placed, so the community is connected and grows hubs.
  membersByLevel0.forEach(members => {
    const localPool: number[] = [members[0]]
    for (let position = 1; position < members.length; position += 1) {
      const source = members[position]
      for (let attachment = 0; attachment < options.intraL0Attachments; attachment += 1) {
        const target = random() < PREFERENTIAL_SHARE
          ? localPool[randomInt(localPool.length)]
          : members[randomInt(position)]
        if (addLink(source, target, 0)) localPool.push(source, target)
      }
    }
  })

  // Tier 2 — sibling level-0 clusters under one level-1 parent. Source is degree-biased
  // (hubs do the talking), target is uniform within the parent community.
  membersByLevel1.forEach(members => {
    if (members.length < 2) return
    const wanted = Math.round(members.length * options.crossL0EdgesPerNode)
    for (let edge = 0; edge < wanted; edge += 1) {
      const source = members[randomInt(members.length)]
      for (let retry = 0; retry < MAX_ENDPOINT_RETRIES; retry += 1) {
        const target = members[randomInt(members.length)]
        if (membership0[target] !== membership0[source] && addLink(source, target, 2)) break
      }
    }
  })

  // Tier 3 — across level-1 communities. Both endpoints are drawn degree-biased, which
  // is what gives the global hubs their long tail.
  const crossLevel1Wanted = Math.round(nodeCount * options.crossL1EdgesPerNode)
  for (let edge = 0; edge < crossLevel1Wanted && endpointPool.length > 0; edge += 1) {
    for (let retry = 0; retry < MAX_ENDPOINT_RETRIES; retry += 1) {
      const source = endpointPool[randomInt(endpointPool.length)]
      const target = endpointPool[randomInt(endpointPool.length)]
      if (membership1[source] !== membership1[target] && addLink(source, target, 4)) break
    }
  }

  // --- the one expander (medium only): hangs off the highest-degree node, mirroring
  // the small fixture's single `__expand__:node:{parentId}:{offset}` pattern ---
  if (options.expanderHiddenCount > 0) {
    let parentIndex = 0
    for (let index = 1; index < nodeCount; index += 1) {
      if (degrees[index] > degrees[parentIndex]) parentIndex = index
    }
    const parentId = nodes[parentIndex].id
    const offset = degrees[parentIndex]
    nodes.push({
      id: `__expand__:node:${parentId}:${offset}`,
      name: `+${options.expanderHiddenCount}`,
      label: 'More',
      expansionKind: 'node',
      expandNodeId: parentId,
      offset,
      hiddenCount: options.expanderHiddenCount,
    })
    links.push({ source: parentId, target: nodes[nodes.length - 1].id, label: 'more' })
    // Membership is positional: the expander joins its parent's clusters.
    membership0.push(membership0[parentIndex])
    membership1.push(membership1[parentIndex])
  }

  // --- cluster levels ---
  const level0Counts = countMembers(membership0, options.level0ClusterCount)
  const level1Counts = countMembers(membership1, options.level1ClusterCount)

  const level0Clusters: GraphCluster[] = level0Counts.map((size, clusterId) => ({
    clusterId,
    // Cluster 0 is deliberately unlabelled: fixture mode never runs LLM naming
    // (name_visible_clusters returns []), so this keeps the `Cluster N` fallback live.
    label: clusterId === 0
      ? ''
      : `${COMMUNITY_WORDS[clusterId % COMMUNITY_WORDS.length]} ${LEVEL_0_NOUNS[clusterId % LEVEL_0_NOUNS.length]}`,
    size,
    parentClusterId: parentOfLevel0[clusterId],
  }))
  const level1Clusters: GraphCluster[] = level1Counts.map((size, clusterId) => ({
    clusterId,
    label: `${COMMUNITY_WORDS[(clusterId * 5 + 3) % COMMUNITY_WORDS.length]} ${LEVEL_1_NOUNS[clusterId % LEVEL_1_NOUNS.length]}`,
    size,
  }))

  const clusterLevels: GraphClusterLevel[] = [
    { level: 0, membership: membership0, clusters: level0Clusters },
    { level: 1, membership: membership1, clusters: level1Clusters },
  ]

  const clusterDebug: GraphClusterDebug = {
    enabled: true,
    status: 'ok',
    message: `synthetic fixture (${nodeCount} nodes)`,
    nodeCount: nodes.length,
    edgeCount: links.length,
    undirectedEdgeCount: links.length,
    levels: clusterLevels.length,
    clusters: options.level0ClusterCount,
  }

  return {
    nodes,
    links,
    csr: buildGraphCsr({ nodes, links }),
    clusterLevels,
    clusterDebug,
  }
}

/** The single expander node of a fixture, if it has one. Mock and test helper. */
export function findExpanderNode(graphData: GraphData): GraphNode | undefined {
  return graphData.nodes.find(node => node.expansionKind === 'node')
}
