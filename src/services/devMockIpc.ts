// Browser fixture mode.
//
// `invokeCommand` routes here whenever the app is running outside Tauri (i.e.
// `npm run dev:frontend` in a plain browser), so the UI has something to render
// without the Rust backend. Every command in src-tauri/src/lib.rs's
// `generate_handler![...]` list is answered from the fixtures, deterministically —
// same call, same bytes, every time.
//
// The database picker is the SCALE picker here: five fake databases, one per rung of
// the ladder (25 / 500 / 5,000 / 15,000 / 50,000 nodes). Switching databases is already a
// clean world-swap in the app, so switching rungs needs no new UI. Every db-scoped
// command carries `id` (the selected database id) — see src/hooks/useGraphData.ts —
// and is answered against that rung's fixture.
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
  FIXTURE_EXPANDER_PARENT_ID,
  buildClusteredGraphFixture,
  buildSchemaFixture,
} from '../fixtures/graphFixtures.ts'
import { buildSyntheticGraphFixture } from '../fixtures/syntheticGraphs.ts'
import { buildCourtListenerFixture } from '../fixtures/courtListenerCitations.ts'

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

/** The ladder, in picker order. Ids are positional and the initial id stays 0. */
export const FIXTURE_DATABASES: Database[] = [
  { id: 0, name: 'Fixture — Small (25)', path: '/fixtures/fixture-small.lbug', relativePath: 'fixtures/fixture-small.lbug' },
  { id: 1, name: 'Fixture — Medium (500)', path: '/fixtures/fixture-medium.lbug', relativePath: 'fixtures/fixture-medium.lbug' },
  { id: 2, name: 'Fixture — Large (5k)', path: '/fixtures/fixture-large.lbug', relativePath: 'fixtures/fixture-large.lbug' },
  { id: 3, name: 'Fixture — Thicc (15k)', path: '/fixtures/fixture-thicc.lbug', relativePath: 'fixtures/fixture-thicc.lbug' },
  { id: 4, name: 'Fixture — Massive (50k)', path: '/fixtures/fixture-massive.lbug', relativePath: 'fixtures/fixture-massive.lbug' },
  // The one REAL database on the ladder: the CourtListener citation core (see
  // src/fixtures/courtListenerCitations.ts for provenance).
  { id: 5, name: 'CourtListener — Citation core (3k)', path: '/fixtures/courtlistener-citations.lbug', relativePath: 'fixtures/courtlistener-citations.lbug' },
]

const SEARCH_RESULT_LIMIT = 25
const EXPAND_BATCH_SIZE = 3

/**
 * One built graph per database id, for the life of the session. The 50k rung costs
 * ~200ms to generate, which is fine once and not fine on every db switch — and
 * memoizing is also what keeps a rung *identical* across switches, so leaving and
 * coming back shows the same world rather than a new one.
 */
const graphByDatabaseId = new Map<number, GraphData>()

function buildGraphFor(databaseId: number): GraphData {
  switch (databaseId) {
    case 1: return buildSyntheticGraphFixture('medium')
    case 2: return buildSyntheticGraphFixture('large')
    case 3: return buildSyntheticGraphFixture('thicc')
    case 4: return buildSyntheticGraphFixture('massive')
    case 5: return buildCourtListenerFixture()
    default: return buildClusteredGraphFixture()
  }
}

/** The selected rung's graph. Built on first request, then reused. */
export function fixtureGraphFor(databaseId: number): GraphData {
  const cached = graphByDatabaseId.get(databaseId)
  if (cached) return cached
  const built = buildGraphFor(databaseId)
  graphByDatabaseId.set(databaseId, built)
  return built
}

function readString(args: Record<string, unknown> | undefined, key: string): string {
  const value = args?.[key]
  return typeof value === 'string' ? value : ''
}

function readNumber(args: Record<string, unknown> | undefined, key: string, fallback: number): number {
  const value = args?.[key]
  return typeof value === 'number' ? value : fallback
}

/** The selected database id, defaulting to the small rung the app opens with. */
function readDatabaseId(args: Record<string, unknown> | undefined): number {
  const id = readNumber(args, 'id', 0)
  return FIXTURE_DATABASES.some(database => database.id === id) ? id : 0
}

function linkEndpoints(link: GraphLink): [string, string] {
  const source = typeof link.source === 'object' ? String(link.source.id) : link.source
  const target = typeof link.target === 'object' ? String(link.target.id) : link.target
  return [source, target]
}

/**
 * Re-slice a fixture's whole cluster hierarchy onto a node subset. `membership` is
 * POSITIONAL, so it has to be rebuilt from the surviving node indexes — never
 * filtered in place — and `size` is recounted from what survived.
 */
function clusterLevelsForIndexes(source: GraphClusterLevel[], keptIndexes: number[]): GraphClusterLevel[] {
  return source.map(level => {
    const membership = keptIndexes.map(index => level.membership[index])
    const sizes = new Map<number, number>()
    membership.forEach(clusterId => sizes.set(clusterId, (sizes.get(clusterId) ?? 0) + 1))
    return {
      level: level.level,
      membership,
      clusters: level.clusters
        .filter(cluster => sizes.has(cluster.clusterId))
        .map(cluster => ({ ...cluster, size: sizes.get(cluster.clusterId) as number })),
    }
  })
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

function matchesQuery(node: GraphNode, needle: string): boolean {
  const haystack = [node.id, node.name, node.label, ...Object.values(node.properties ?? {})]
  return haystack.some(value => value.toLowerCase().includes(needle))
}

function searchNodes(databaseId: number, query: string): GraphNode[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []

  const matches: GraphNode[] = []
  const nodes = fixtureGraphFor(databaseId).nodes
  for (let index = 0; index < nodes.length && matches.length < SEARCH_RESULT_LIMIT; index += 1) {
    const node = nodes[index]
    if (node.expansionKind === 'node' || node.id.startsWith('__expand__:')) continue
    if (matchesQuery(node, needle)) matches.push(node)
  }
  return matches
}

/** The requested node plus its direct neighbors, with the hierarchy re-sliced. */
function neighborhood(databaseId: number, nodeId: string): GraphData {
  const fixture = fixtureGraphFor(databaseId)
  const keep = new Set<string>([nodeId])

  fixture.links.forEach(link => {
    const [source, target] = linkEndpoints(link)
    if (source === nodeId) keep.add(target)
    if (target === nodeId) keep.add(source)
  })

  // The real command puts the focus node first; keep that so the UI matches.
  const keptIndexes: number[] = []
  fixture.nodes.forEach((node, index) => {
    if (keep.has(node.id)) keptIndexes.push(index)
  })
  keptIndexes.sort((a, b) => (
    Number(fixture.nodes[a].id !== nodeId) - Number(fixture.nodes[b].id !== nodeId) || a - b
  ))

  const nodes = keptIndexes.map(index => fixture.nodes[index])
  const links = fixture.links.filter(link => {
    const [source, target] = linkEndpoints(link)
    return keep.has(source) && keep.has(target)
  })

  return withDebug(nodes, links, clusterLevelsForIndexes(fixture.clusterLevels ?? [], keptIndexes))
}

/**
 * The full fixture with one expander swapped for a fresh batch of nodes plus a
 * smaller expander, mirroring what expand_node_from_full does in Rust. New nodes are
 * appended, so membership only needs extending — positionally, at every level.
 *
 * Only the small and medium rungs have an expander at all; large, thicc and massive
 * have none, so the UI can never reach this path there (useGraphData.handleNodeClick only
 * fires expand_node for nodes with `expansionKind === 'node'`). A direct call still
 * gets a real answer instead of a silent no-op: an informative rejection.
 */
function expanded(databaseId: number, nodeId: string, requestedOffset?: number): GraphData {
  const fixture = fixtureGraphFor(databaseId)
  const expander = fixture.nodes.find(node => (
    node.expansionKind === 'node' && (node.expandNodeId === nodeId || !nodeId)
  ))
  if (!expander) {
    throw new Error(
      `Fixture mode cannot expand "${nodeId}" in database ${databaseId}: this fixture has no expander node. Only the small and medium rungs page their neighbors.`,
    )
  }

  const parentId = expander.expandNodeId ?? nodeId
  const keptIndexes: number[] = []
  fixture.nodes.forEach((node, index) => {
    if (node.id !== expander.id) keptIndexes.push(index)
  })
  const nodes = keptIndexes.map(index => fixture.nodes[index])
  const links = fixture.links.filter(link => linkEndpoints(link)[1] !== expander.id)

  const hiddenCount = expander.hiddenCount ?? 0
  const offset = requestedOffset ?? expander.offset ?? 0
  const remaining = Math.max(0, hiddenCount - EXPAND_BATCH_SIZE)
  const nextOffset = offset + EXPAND_BATCH_SIZE
  // Synthetic rungs use `t`-prefixed ids; keep the batch in the same namespace so it
  // can never collide with the fixture it is being merged into.
  const batchPrefix = parentId.startsWith('t') ? 't9' : '9'

  for (let batchIndex = 0; batchIndex < EXPAND_BATCH_SIZE; batchIndex += 1) {
    const rowid = offset + batchIndex
    const newId = `${batchPrefix}:${rowid}`
    nodes.push({
      id: newId,
      name: `Expanded neighbor ${rowid}`,
      label: 'Bug',
      tableId: 9,
      rowid,
      properties: { title: `Expanded neighbor ${rowid}`, status: 'open', priority: 'P2' },
    })
    links.push({ source: parentId, target: newId, label: 'DUPLICATE_OF' })
  }

  if (remaining > 0) {
    const expanderId = `__expand__:node:${parentId}:${nextOffset}`
    nodes.push({
      id: expanderId,
      name: `+${remaining}`,
      label: 'More',
      expansionKind: 'node',
      expandNodeId: parentId,
      offset: nextOffset,
      hiddenCount: remaining,
    })
    links.push({ source: parentId, target: expanderId, label: 'more' })
  }

  // Membership is positional: re-slice for the removed expander, then give every
  // appended node the same cluster as the node it was expanded from.
  const appended = nodes.length - keptIndexes.length
  const parentIndex = fixture.nodes.findIndex(node => node.id === parentId)
  const clusterLevels = clusterLevelsForIndexes(fixture.clusterLevels ?? [], keptIndexes).map((level, levelIndex) => {
    const parentCluster = parentIndex >= 0
      ? (fixture.clusterLevels ?? [])[levelIndex].membership[parentIndex]
      : 0
    const membership = [
      ...level.membership,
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
      return FIXTURE_DATABASES as T

    case 'get_initial_database_id':
      return FIXTURE_DATABASES[0].id as T

    case 'get_graph':
    case 'execute_query':
      // The query text is ignored: fixture mode always serves the selected rung.
      return fixtureGraphFor(readDatabaseId(args)) as T

    case 'get_schema_graph':
      // One schema for the whole ladder: scale lives in the data graph, not here.
      return buildSchemaFixture() as T

    case 'search_nodes':
      return searchNodes(readDatabaseId(args), readString(args, 'query')) as T

    case 'get_node_neighborhood':
      return neighborhood(readDatabaseId(args), readString(args, 'nodeId')) as T

    case 'expand_node':
      return expanded(
        readDatabaseId(args),
        readString(args, 'nodeId') || FIXTURE_EXPANDER_PARENT_ID,
        typeof args?.offset === 'number' ? args.offset : undefined,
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
