// Browser fixture mode.
//
// `invokeCommand` routes here whenever the app is running outside Tauri (i.e.
// `npm run dev:frontend` in a plain browser), so the UI has something to render
// without the Rust backend. Every command in src-tauri/src/lib.rs's
// `generate_handler![...]` list is answered from src/fixtures/graphFixtures.ts,
// deterministically — same call, same bytes, every time.
//
// This module is only ever reached through a dynamic import, so it stays out of
// the eager production chunk.

import type {
  Database,
  GraphClusterLevel,
  GraphData,
  GraphLink,
  GraphNode,
  LlmClusterNameResult,
} from '../types/graph.ts'
import {
  FIXTURE_EXPANDER_HIDDEN_COUNT,
  FIXTURE_EXPANDER_ID,
  FIXTURE_EXPANDER_OFFSET,
  FIXTURE_EXPANDER_PARENT_ID,
  buildClusteredGraphFixture,
  buildSchemaFixture,
  fixtureLevel0Cluster,
  fixtureNodeIds,
} from '../fixtures/graphFixtures.ts'

/** Commands this fixture backend can answer, in the order lib.rs registers them. */
const SUPPORTED_COMMANDS = [
  'get_databases',
  'get_initial_database_id',
  'name_visible_clusters',
  'add_database',
  'get_directories',
  'get_graph',
  'get_schema_graph',
  'search_nodes',
  'get_node_neighborhood',
  'expand_node',
  'execute_query',
] as const

const FIXTURE_DATABASE: Database = {
  id: 0,
  name: 'fixture-graph',
  path: '/fixtures/fixture-graph.lbug',
  relativePath: 'fixtures/fixture-graph.lbug',
}

const SEARCH_RESULT_LIMIT = 25
const EXPAND_BATCH_SIZE = 3

function readString(args: Record<string, unknown> | undefined, key: string): string {
  const value = args?.[key]
  return typeof value === 'string' ? value : ''
}

function readNumber(args: Record<string, unknown> | undefined, key: string, fallback: number): number {
  const value = args?.[key]
  return typeof value === 'number' ? value : fallback
}

/** Level-0 cluster of each fixture node, by node id. */
const clusterByNodeId = new Map(fixtureNodeIds().map((id, index) => [id, fixtureLevel0Cluster(index)]))

function clusterOf(nodeId: string): number {
  return clusterByNodeId.get(nodeId) ?? clusterByNodeId.get(FIXTURE_EXPANDER_PARENT_ID) ?? 0
}

/**
 * Rebuild a single-level hierarchy for an arbitrary node subset. `membership` is
 * positional, so it has to be recomputed any time the node list changes.
 */
function clusterLevelsForNodes(nodes: GraphNode[]): GraphClusterLevel[] {
  const membership = nodes.map(node => clusterOf(node.id))
  const sizes = new Map<number, number>()
  membership.forEach(clusterId => sizes.set(clusterId, (sizes.get(clusterId) ?? 0) + 1))

  return [{
    level: 0,
    membership,
    clusters: [...sizes.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([clusterId, size]) => ({ clusterId, label: `Cluster ${clusterId}`, size })),
  }]
}

function withDebug(nodes: GraphNode[], links: GraphLink[], clusterLevels?: GraphClusterLevel[]): GraphData {
  return {
    nodes,
    links,
    clusterLevels,
    clusterDebug: {
      enabled: true,
      status: 'ok',
      message: 'fixture mode (no database attached)',
      nodeCount: nodes.length,
      edgeCount: links.length,
      undirectedEdgeCount: links.length,
      levels: clusterLevels?.length ?? 0,
      clusters: clusterLevels?.[0]?.clusters.length ?? 0,
    },
  }
}

function linkEndpoints(link: GraphLink): [string, string] {
  const source = typeof link.source === 'object' ? String(link.source.id) : link.source
  const target = typeof link.target === 'object' ? String(link.target.id) : link.target
  return [source, target]
}

function matchesQuery(node: GraphNode, needle: string): boolean {
  const haystack = [node.id, node.name, node.label, ...Object.values(node.properties ?? {})]
  return haystack.some(value => value.toLowerCase().includes(needle))
}

function searchNodes(query: string): GraphNode[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []

  return buildClusteredGraphFixture().nodes
    .filter(node => node.expansionKind !== 'node' && !node.id.startsWith('__expand__:'))
    .filter(node => matchesQuery(node, needle))
    .slice(0, SEARCH_RESULT_LIMIT)
}

/** The requested node plus its direct neighbors, with a rebuilt hierarchy. */
function neighborhood(nodeId: string): GraphData {
  const fixture = buildClusteredGraphFixture()
  const keep = new Set<string>([nodeId])

  fixture.links.forEach(link => {
    const [source, target] = linkEndpoints(link)
    if (source === nodeId) keep.add(target)
    if (target === nodeId) keep.add(source)
  })

  // The real command puts the focus node first; keep that so the UI matches.
  const nodes = fixture.nodes
    .filter(node => keep.has(node.id))
    .sort((a, b) => Number(a.id !== nodeId) - Number(b.id !== nodeId))
  const links = fixture.links.filter(link => {
    const [source, target] = linkEndpoints(link)
    return keep.has(source) && keep.has(target)
  })

  return withDebug(nodes, links, clusterLevelsForNodes(nodes))
}

/**
 * The full fixture with the old expander swapped for a fresh batch of nodes plus
 * a smaller expander, mirroring what expand_node_from_full does in Rust. New
 * nodes are appended, so the existing membership arrays only need extending.
 */
function expanded(nodeId: string, offset: number): GraphData {
  const fixture = buildClusteredGraphFixture()
  const nodes = fixture.nodes.filter(node => node.id !== FIXTURE_EXPANDER_ID)
  const links = fixture.links.filter(link => linkEndpoints(link)[1] !== FIXTURE_EXPANDER_ID)
  const baseCount = nodes.length

  const remaining = Math.max(0, FIXTURE_EXPANDER_HIDDEN_COUNT - EXPAND_BATCH_SIZE)
  const nextOffset = offset + EXPAND_BATCH_SIZE

  for (let batchIndex = 0; batchIndex < EXPAND_BATCH_SIZE; batchIndex += 1) {
    const newId = `9:${offset + batchIndex}`
    nodes.push({
      id: newId,
      name: `Expanded neighbor ${offset + batchIndex}`,
      label: 'Bug',
      tableId: 9,
      rowid: offset + batchIndex,
      properties: { title: `Expanded neighbor ${offset + batchIndex}`, status: 'open', priority: 'P2' },
    })
    links.push({ source: nodeId, target: newId, label: 'DUPLICATE_OF' })
  }

  if (remaining > 0) {
    const expanderId = `__expand__:node:${nodeId}:${nextOffset}`
    nodes.push({
      id: expanderId,
      name: `+${remaining}`,
      label: 'More',
      expansionKind: 'node',
      expandNodeId: nodeId,
      offset: nextOffset,
      hiddenCount: remaining,
    })
    links.push({ source: nodeId, target: expanderId, label: 'more' })
  }

  // Membership is positional: drop the removed expander's entry, then give every
  // appended node the same cluster as the node it was expanded from.
  const appended = nodes.length - baseCount
  const parentIndex = fixture.nodes.findIndex(node => node.id === nodeId)
  const clusterLevels = (fixture.clusterLevels ?? []).map(level => {
    const parentCluster = parentIndex >= 0 ? level.membership[parentIndex] : 0
    const membership = [
      ...level.membership.slice(0, baseCount),
      ...Array.from({ length: appended }, () => parentCluster),
    ]
    const sizes = new Map<number, number>()
    membership.forEach(clusterId => sizes.set(clusterId, (sizes.get(clusterId) ?? 0) + 1))
    return {
      ...level,
      membership,
      clusters: level.clusters.map(cluster => ({ ...cluster, size: sizes.get(cluster.clusterId) ?? cluster.size })),
    }
  })

  return withDebug(nodes, links, clusterLevels)
}

/**
 * Fixture-mode stand-in for the Tauri `invoke` bridge. Rejects — loudly — for the
 * commands that only make sense against a real filesystem or a real database.
 */
export async function mockInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  switch (command) {
    case 'get_databases':
      return [FIXTURE_DATABASE] as T

    case 'get_initial_database_id':
      return FIXTURE_DATABASE.id as T

    case 'get_graph':
    case 'execute_query':
      // The query text is ignored: fixture mode always serves the same graph.
      return buildClusteredGraphFixture() as T

    case 'get_schema_graph':
      return buildSchemaFixture() as T

    case 'search_nodes':
      return searchNodes(readString(args, 'query')) as T

    case 'get_node_neighborhood':
      return neighborhood(readString(args, 'nodeId')) as T

    case 'expand_node':
      return expanded(
        readString(args, 'nodeId') || FIXTURE_EXPANDER_PARENT_ID,
        readNumber(args, 'offset', FIXTURE_EXPANDER_OFFSET),
      ) as T

    case 'name_visible_clusters':
      // Always empty, so fixture mode never simulates (or bills for) LLM naming.
      return [] as LlmClusterNameResult[] as T

    case 'get_directories':
    case 'add_database':
      throw new Error(
        `Fixture mode cannot run "${command}": browsing the filesystem and attaching a database need the Tauri desktop app. Run "npm run dev" instead.`,
      )

    default:
      throw new Error(
        `Fixture mode has no handler for "${command}". Supported commands: ${SUPPORTED_COMMANDS.join(', ')}.`,
      )
  }
}
