// Deterministic graph fixtures shared by the characterization tests and by the
// browser fixture mode (src/services/devMockIpc.ts).
//
// Everything here is a literal: no Math.random, no Date.now, no I/O. Two calls to
// the same builder must produce deeply equal — but never shared — objects, so a
// test is free to mutate what it gets back.
//
// The shapes mirror what src-tauri/src/lib.rs actually serializes:
//   - node ids are `{tableId}:{rowid}` (Rust `id_to_string`)
//   - expander ids are `__expand__:node:{parentId}:{offset}` (Rust `make_expander_node`)
//   - `membership` is indexed by position in `nodes` and covers expander nodes too
//   - the coarsest level is the highest `level` number; level 0 is the finest
//   - only non-top levels carry `parentClusterId`

import type {
  GraphCluster,
  GraphClusterDebug,
  GraphClusterLevel,
  GraphData,
  GraphLink,
  GraphNode,
} from '../types/graph.ts'

/** Level-0 cluster of each of the 24 real nodes, indexed by node position. */
const LEVEL_0_MEMBERSHIP = [
  0, 0, 0, 0, 0, 0,
  1, 1, 1, 1, 1,
  2, 2, 2,
  3, 3, 3, 3,
  4, 4, 4, 4,
  5, 5,
]

/** Level-1 cluster of each level-0 cluster, indexed by level-0 cluster id. */
const LEVEL_0_TO_LEVEL_1 = [0, 0, 0, 1, 1, 1]

/** The one expander node in the clustered fixture, and the node it hangs off. */
export const FIXTURE_EXPANDER_PARENT_ID = '1:0'
export const FIXTURE_EXPANDER_OFFSET = 12
export const FIXTURE_EXPANDER_ID = `__expand__:node:${FIXTURE_EXPANDER_PARENT_ID}:${FIXTURE_EXPANDER_OFFSET}`
export const FIXTURE_EXPANDER_HIDDEN_COUNT = 7

interface NodeSpec {
  id: string
  name: string
  label: string
  tableId: number
  rowid: number
  properties: Record<string, string>
}

const NODE_SPECS: NodeSpec[] = [
  // --- level-0 cluster 0 (node indexes 0-5) ---
  // `notes` is deliberately blank on 1:0 and whitespace-only on 1:1 so display
  // tests can exercise the "selected column is blank -> fall back to name" path.
  { id: '1:0', name: 'Crash on launch', label: 'Bug', tableId: 1, rowid: 0, properties: { title: 'Crash on launch', status: 'open', priority: 'P0', notes: '' } },
  { id: '1:1', name: 'Slow query on dashboard', label: 'Bug', tableId: 1, rowid: 1, properties: { title: 'Slow query on dashboard', status: 'open', priority: 'P1', notes: '   ' } },
  { id: '1:2', name: 'Memory leak in parser', label: 'Bug', tableId: 1, rowid: 2, properties: { title: 'Memory leak in parser', status: 'triaged', priority: 'P1', notes: 'reproduced locally' } },
  { id: '1:3', name: 'Broken link in footer', label: 'Bug', tableId: 1, rowid: 3, properties: { title: 'Broken link in footer', status: 'open', priority: 'P3', notes: 'cosmetic' } },
  { id: '1:4', name: 'Timeout on export', label: 'Bug', tableId: 1, rowid: 4, properties: { title: 'Timeout on export', status: 'triaged', priority: 'P2', notes: 'large datasets only' } },
  { id: '1:5', name: 'Wrong timezone offset', label: 'Bug', tableId: 1, rowid: 5, properties: { title: 'Wrong timezone offset', status: 'open', priority: 'P2', notes: 'DST boundary' } },
  // --- level-0 cluster 1 (node indexes 6-10) ---
  { id: '1:6', name: 'Duplicate notifications', label: 'Bug', tableId: 1, rowid: 6, properties: { title: 'Duplicate notifications', status: 'open', priority: 'P2', notes: 'retry storm' } },
  { id: '1:7', name: 'Crash on resize', label: 'Bug', tableId: 1, rowid: 7, properties: { title: 'Crash on resize', status: 'open', priority: 'P1', notes: 'multi monitor' } },
  { id: '1:8', name: 'Missing icon assets', label: 'Bug', tableId: 1, rowid: 8, properties: { title: 'Missing icon assets', status: 'closed', priority: 'P3', notes: 'shipped fix' } },
  { id: '1:9', name: 'Stale cache entries', label: 'Bug', tableId: 1, rowid: 9, properties: { title: 'Stale cache entries', status: 'triaged', priority: 'P2', notes: 'invalidation bug' } },
  { id: '2:0', name: 'renderer', label: 'Component', tableId: 2, rowid: 0, properties: { name: 'renderer', owner: 'graphics', language: 'rust' } },
  // --- level-0 cluster 2 (node indexes 11-13) ---
  { id: '2:1', name: 'parser', label: 'Component', tableId: 2, rowid: 1, properties: { name: 'parser', owner: 'core', language: 'rust' } },
  { id: '2:2', name: 'scheduler', label: 'Component', tableId: 2, rowid: 2, properties: { name: 'scheduler', owner: 'core', language: 'rust' } },
  { id: '2:3', name: 'storage', label: 'Component', tableId: 2, rowid: 3, properties: { name: 'storage', owner: 'core', language: 'rust' } },
  // --- level-0 cluster 3 (node indexes 14-17) ---
  { id: '2:4', name: 'network', label: 'Component', tableId: 2, rowid: 4, properties: { name: 'network', owner: 'platform', language: 'rust' } },
  { id: '2:5', name: 'auth', label: 'Component', tableId: 2, rowid: 5, properties: { name: 'auth', owner: 'platform', language: 'go' } },
  { id: '2:6', name: 'ui-shell', label: 'Component', tableId: 2, rowid: 6, properties: { name: 'ui-shell', owner: 'platform', language: 'typescript' } },
  { id: '2:7', name: 'telemetry', label: 'Component', tableId: 2, rowid: 7, properties: { name: 'telemetry', owner: 'platform', language: 'go' } },
  // --- level-0 cluster 4 (node indexes 18-21) ---
  { id: '3:0', name: 'Ada Lovelace', label: 'Person', tableId: 3, rowid: 0, properties: { full_name: 'Ada Lovelace', email: 'ada@example.test', team: 'core' } },
  { id: '3:1', name: 'Grace Hopper', label: 'Person', tableId: 3, rowid: 1, properties: { full_name: 'Grace Hopper', email: 'grace@example.test', team: 'core' } },
  { id: '3:2', name: 'Alan Turing', label: 'Person', tableId: 3, rowid: 2, properties: { full_name: 'Alan Turing', email: 'alan@example.test', team: 'platform' } },
  { id: '3:3', name: 'Barbara Liskov', label: 'Person', tableId: 3, rowid: 3, properties: { full_name: 'Barbara Liskov', email: 'barbara@example.test', team: 'platform' } },
  // --- level-0 cluster 5 (node indexes 22-23) ---
  { id: '3:4', name: 'Ken Thompson', label: 'Person', tableId: 3, rowid: 4, properties: { full_name: 'Ken Thompson', email: 'ken@example.test', team: 'systems' } },
  { id: '3:5', name: 'Radia Perlman', label: 'Person', tableId: 3, rowid: 5, properties: { full_name: 'Radia Perlman', email: 'radia@example.test', team: 'systems' } },
]

/**
 * Intra-cluster chains plus deliberately chosen cross-cluster edges.
 *
 * The cross-cluster edges are picked so that both aggregate-edge branches fire at
 * every drill level: some cluster pairs are joined by two edges (label becomes
 * "2 edges") and some by exactly one (label is passed through verbatim).
 */
const LINK_SPECS: Array<[number, number, string]> = [
  // chains inside level-0 cluster 0
  [0, 1, 'DUPLICATE_OF'],
  [1, 2, 'DUPLICATE_OF'],
  [2, 3, 'DUPLICATE_OF'],
  [3, 4, 'DUPLICATE_OF'],
  [4, 5, 'DUPLICATE_OF'],
  // chains inside level-0 cluster 1
  [6, 7, 'DUPLICATE_OF'],
  [7, 8, 'DUPLICATE_OF'],
  [8, 9, 'DUPLICATE_OF'],
  [9, 10, 'AFFECTS'],
  // chains inside level-0 cluster 2
  [11, 12, 'DEPENDS_ON'],
  [12, 13, 'DEPENDS_ON'],
  // chains inside level-0 cluster 3
  [14, 15, 'DEPENDS_ON'],
  [15, 16, 'DEPENDS_ON'],
  [16, 17, 'DEPENDS_ON'],
  // chains inside level-0 cluster 4
  [18, 19, 'WORKS_WITH'],
  [19, 20, 'WORKS_WITH'],
  [20, 21, 'WORKS_WITH'],
  // chain inside level-0 cluster 5
  [22, 23, 'WORKS_WITH'],
  // cross level-0 clusters, both ends inside level-1 cluster 0
  [5, 6, 'DUPLICATE_OF'],
  [4, 7, 'BLOCKS'],
  [8, 11, 'AFFECTS'],
  // cross level-1 clusters, 0 -> 1 (two edges, so they aggregate to "2 edges")
  [13, 14, 'DEPENDS_ON'],
  [12, 18, 'OWNED_BY'],
  // cross level-0 clusters, both ends inside level-1 cluster 1
  [17, 18, 'OWNED_BY'],
  [21, 22, 'WORKS_WITH'],
  // cross level-1 clusters, 1 -> 0 (single edge, so its own label survives)
  [19, 2, 'REPORTED'],
]

/** Level-0 cluster labels. Cluster 2 is blank on purpose: it locks the
 *  `cluster.label || \`Cluster ${clusterId}\`` fallback in buildClusterDrillGraph. */
const LEVEL_0_LABELS = [
  'Launch crashes',
  'Notification defects',
  '',
  'Platform components',
  'Core maintainers',
  'Systems veterans',
]

const LEVEL_1_LABELS = ['Product defects', 'People and platform']

function buildRealNodes(): GraphNode[] {
  return NODE_SPECS.map(spec => ({
    id: spec.id,
    name: spec.name,
    label: spec.label,
    tableId: spec.tableId,
    rowid: spec.rowid,
    properties: { ...spec.properties },
  }))
}

function buildExpanderNode(): GraphNode {
  return {
    id: FIXTURE_EXPANDER_ID,
    name: `+${FIXTURE_EXPANDER_HIDDEN_COUNT}`,
    label: 'More',
    expansionKind: 'node',
    expandNodeId: FIXTURE_EXPANDER_PARENT_ID,
    offset: FIXTURE_EXPANDER_OFFSET,
    hiddenCount: FIXTURE_EXPANDER_HIDDEN_COUNT,
  }
}

function buildLinks(): GraphLink[] {
  const links: GraphLink[] = LINK_SPECS.map(([source, target, label]) => ({
    source: NODE_SPECS[source].id,
    target: NODE_SPECS[target].id,
    label,
  }))
  links.push({ source: FIXTURE_EXPANDER_PARENT_ID, target: FIXTURE_EXPANDER_ID, label: 'more' })
  return links
}

/** Membership over all 25 nodes: the expander sits in the same clusters as its parent. */
function buildMembership(level: 0 | 1): number[] {
  const perNode = LEVEL_0_MEMBERSHIP.map(clusterId => (
    level === 0 ? clusterId : LEVEL_0_TO_LEVEL_1[clusterId]
  ))
  const expanderLevel0 = LEVEL_0_MEMBERSHIP[NODE_SPECS.findIndex(spec => spec.id === FIXTURE_EXPANDER_PARENT_ID)]
  perNode.push(level === 0 ? expanderLevel0 : LEVEL_0_TO_LEVEL_1[expanderLevel0])
  return perNode
}

function countMembers(membership: number[], clusterId: number) {
  return membership.filter(id => id === clusterId).length
}

function buildClusterLevels(): GraphClusterLevel[] {
  const level0Membership = buildMembership(0)
  const level1Membership = buildMembership(1)

  const level0Clusters: GraphCluster[] = LEVEL_0_LABELS.map((label, clusterId) => ({
    clusterId,
    label,
    size: countMembers(level0Membership, clusterId),
    parentClusterId: LEVEL_0_TO_LEVEL_1[clusterId],
  }))
  const level1Clusters: GraphCluster[] = LEVEL_1_LABELS.map((label, clusterId) => ({
    clusterId,
    label,
    size: countMembers(level1Membership, clusterId),
  }))

  // Both `clusters` arrays are deliberately shuffled out of id order so tests can
  // prove buildClusterDrillGraph really sorts (size desc, then cluster id asc)
  // instead of just preserving backend order.
  const shuffledLevel0 = [2, 5, 0, 3, 1, 4].map(clusterId => level0Clusters[clusterId])
  const shuffledLevel1 = [1, 0].map(clusterId => level1Clusters[clusterId])

  return [
    { level: 0, membership: level0Membership, clusters: shuffledLevel0 },
    { level: 1, membership: level1Membership, clusters: shuffledLevel1 },
  ]
}

function buildClusterDebug(nodeCount: number, edgeCount: number, levels: number, clusters: number): GraphClusterDebug {
  return {
    enabled: true,
    status: 'ok',
    message: 'fixture clustering',
    nodeCount,
    edgeCount,
    undirectedEdgeCount: edgeCount,
    levels,
    clusters,
  }
}

/**
 * 24 real nodes + 1 expander, with a two-level cluster hierarchy:
 * level 1 (coarsest) has 2 clusters, level 0 has 6 clusters that name their parent.
 */
export function buildClusteredGraphFixture(): GraphData {
  const nodes = [...buildRealNodes(), buildExpanderNode()]
  const links = buildLinks()
  const clusterLevels = buildClusterLevels()

  return {
    nodes,
    links,
    clusterLevels,
    clusterDebug: buildClusterDebug(nodes.length, links.length, clusterLevels.length, LEVEL_0_LABELS.length),
  }
}

/**
 * The same graph with no `clusterLevels` at all — every node instead carries a
 * `community`, which is the only input buildCommunityClusterLevels can use.
 */
export function buildCommunityGraphFixture(): GraphData {
  const realNodes = buildRealNodes().map((node, index) => ({
    ...node,
    community: LEVEL_0_MEMBERSHIP[index],
  }))
  const expander = {
    ...buildExpanderNode(),
    community: LEVEL_0_MEMBERSHIP[0],
  }
  const nodes = [...realNodes, expander]
  const links = buildLinks()

  return {
    nodes,
    links,
    clusterDebug: buildClusterDebug(nodes.length, links.length, 0, 0),
  }
}

/** The level-0 cluster id of a real fixture node, by node index. Test helper. */
export function fixtureLevel0Cluster(nodeIndex: number) {
  return LEVEL_0_MEMBERSHIP[nodeIndex]
}

/** Ids of the real fixture nodes, in node order. Test and mock helper. */
export function fixtureNodeIds() {
  return NODE_SPECS.map(spec => spec.id)
}

/**
 * A small schema graph: four node tables, one of which has a self-referencing
 * relationship (`Bug -[DUPLICATE_OF]-> Bug`) to exercise expandSchemaSelfLinks.
 */
export function buildSchemaFixture(): GraphData {
  const tables: Array<{ id: string; properties: Record<string, string> }> = [
    { id: 'Bug', properties: { id: 'INT64', title: 'STRING', status: 'STRING' } },
    { id: 'Component', properties: { id: 'INT64', name: 'STRING' } },
    { id: 'Person', properties: { id: 'INT64', full_name: 'STRING' } },
    { id: 'Team', properties: { id: 'INT64', name: 'STRING' } },
  ]

  const nodes: GraphNode[] = tables.map(table => ({
    id: table.id,
    name: table.id,
    label: 'Node Table',
    properties: { ...table.properties },
    colorKey: `schema-node:${table.id}`,
  }))

  const links: GraphLink[] = [
    { source: 'Bug', target: 'Component', label: 'AFFECTS' },
    { source: 'Bug', target: 'Bug', label: 'DUPLICATE_OF' },
    { source: 'Person', target: 'Bug', label: 'REPORTED' },
    { source: 'Person', target: 'Team', label: 'MEMBER_OF' },
  ]

  return {
    nodes,
    links,
    clusterDebug: buildClusterDebug(nodes.length, links.length, 0, 0),
  }
}
