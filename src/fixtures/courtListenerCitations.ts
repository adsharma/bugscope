// The CourtListener citation core — REAL data, unlike every other fixture.
//
// src/fixtures/data/courtlistenerCitations.json is the top 3,000 U.S. opinion clusters
// by citation count with all 28,929 citation edges among them, extracted from a local
// CourtListener bulk snapshot (2026-06-30) and clustered with deterministic two-level
// Louvain at extraction time. The communities that fall out are recognizable doctrine —
// Iqbal (pleading), Strickland (habeas), Terry (Fourth Amendment), Daubert (expert
// evidence), International Shoe (personal jurisdiction) — each labeled by its
// most-cited member. The JSON is a checked-in artifact: it cannot be regenerated
// without the ~341GB corpus, so it is data, not build output.
//
// The JSON is stored compactly (parallel arrays, node rows as tuples) to keep the
// checked-in size down; this module is the only place that knows that layout. The
// builder honors the fixture contract (see graphFixtures.ts): deterministic, and two
// calls share no objects — every array and record is built fresh from the raw import.
//
// Node ids use table namespace `4:` — 1/2/3/9 belong to the classic fixture and its
// expander batches, `t*` to the synthetic ladder.

import type {
  GraphCluster,
  GraphClusterLevel,
  GraphData,
  GraphLink,
  GraphNode,
} from '../types/graph.ts'
import raw from './data/courtlistenerCitations.json'

interface RawLevel {
  level: number
  membership: number[]
  clusters: Array<{ clusterId: number; label: string; size: number; parentClusterId?: number }>
}

interface RawCitationCore {
  meta: { source: string; selection: string; generated: string }
  courtLabels: string[]
  /** CourtListener opinion-cluster ids, node order — provenance + deep-link. */
  sourceClusterIds: number[]
  /** Per node: [caseName, year | null, courtLabelIndex, citationCount]. */
  nodes: Array<[string, number | null, number, number]>
  /** Citing -> cited, as node indexes. */
  links: Array<[number, number]>
  levels: RawLevel[]
}

const core = raw as unknown as RawCitationCore

export const COURTLISTENER_TABLE_ID = 4
export const COURTLISTENER_NODE_COUNT = core.nodes.length
export const COURTLISTENER_EDGE_COUNT = core.links.length

/** The fixture id of node index i — `4:{i}`, the shape Rust's id_to_string produces. */
export function courtListenerNodeId(index: number): string {
  return `${COURTLISTENER_TABLE_ID}:${index}`
}

function buildNodes(): GraphNode[] {
  return core.nodes.map(([caseName, year, courtIndex, citationCount], index) => ({
    id: courtListenerNodeId(index),
    name: caseName,
    label: core.courtLabels[courtIndex],
    tableId: COURTLISTENER_TABLE_ID,
    rowid: index,
    properties: {
      case: caseName,
      year: year === null ? '' : String(year),
      court: core.courtLabels[courtIndex],
      cited_by: String(citationCount),
      courtlistener: `https://www.courtlistener.com/opinion/${core.sourceClusterIds[index]}/`,
    },
  }))
}

function buildLinks(): GraphLink[] {
  return core.links.map(([citing, cited]) => ({
    source: courtListenerNodeId(citing),
    target: courtListenerNodeId(cited),
    label: 'CITES',
  }))
}

function buildClusterLevels(): GraphClusterLevel[] {
  return core.levels.map(level => ({
    level: level.level,
    membership: [...level.membership],
    clusters: level.clusters.map((cluster): GraphCluster => (
      cluster.parentClusterId === undefined
        ? { clusterId: cluster.clusterId, label: cluster.label, size: cluster.size }
        : {
            clusterId: cluster.clusterId,
            label: cluster.label,
            size: cluster.size,
            parentClusterId: cluster.parentClusterId,
          }
    )),
  }))
}

/**
 * The citation core as a GraphData world: 3,000 real cases, 28,929 CITES edges, and a
 * two-level Louvain hierarchy. No expander — like the large synthetic rungs, this world
 * pages nothing.
 */
export function buildCourtListenerFixture(): GraphData {
  const nodes = buildNodes()
  const links = buildLinks()
  const clusterLevels = buildClusterLevels()
  return {
    nodes,
    links,
    clusterLevels,
    clusterDebug: {
      enabled: true,
      status: 'ok',
      message: `courtlistener citation core (${core.meta.source})`,
      nodeCount: nodes.length,
      edgeCount: links.length,
      undirectedEdgeCount: links.length,
      levels: clusterLevels.length,
      clusters: clusterLevels[0].clusters.length,
    },
  }
}
