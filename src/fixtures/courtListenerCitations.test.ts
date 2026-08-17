import { describe, expect, it } from 'vitest'
import {
  COURTLISTENER_EDGE_COUNT,
  COURTLISTENER_NODE_COUNT,
  buildCourtListenerFixture,
  courtListenerNodeId,
} from './courtListenerCitations.ts'

// The JSON is a checked-in extraction artifact, so these are shape INVARIANTS the app
// depends on, not characterization of numbers that might drift: if the extraction is
// ever re-run, these must still hold.

describe('buildCourtListenerFixture', () => {
  const fixture = buildCourtListenerFixture()

  it('is the advertised size, with unique ids in the 4: namespace', () => {
    expect(fixture.nodes).toHaveLength(COURTLISTENER_NODE_COUNT)
    expect(fixture.links).toHaveLength(COURTLISTENER_EDGE_COUNT)
    expect(COURTLISTENER_NODE_COUNT).toBe(3000)

    const ids = new Set(fixture.nodes.map(node => node.id))
    expect(ids.size).toBe(fixture.nodes.length)
    fixture.nodes.forEach((node, index) => {
      expect(node.id).toBe(courtListenerNodeId(index))
      expect(node.tableId).toBe(4)
      expect(node.rowid).toBe(index)
    })
  })

  it('has real case metadata on every node', () => {
    for (const node of fixture.nodes) {
      expect(node.name.length).toBeGreaterThan(0)
      expect(node.label.length).toBeGreaterThan(0)
      expect(node.properties?.case).toBe(node.name)
      expect(node.properties?.courtlistener).toMatch(/^https:\/\/www\.courtlistener\.com\/opinion\/\d+\/$/)
    }
    // The known apex of the core: Iqbal is the most-cited case in U.S. law.
    expect(fixture.nodes[0].name).toBe('Ashcroft v. Iqbal')
    expect(fixture.nodes[0].label).toBe('SCOTUS')
  })

  it('links only reference nodes that exist, are CITES, and never self-cite', () => {
    const ids = new Set(fixture.nodes.map(node => node.id))
    for (const link of fixture.links) {
      expect(ids.has(link.source as string)).toBe(true)
      expect(ids.has(link.target as string)).toBe(true)
      expect(link.source).not.toBe(link.target)
      expect(link.label).toBe('CITES')
    }
  })

  it('carries a two-level hierarchy whose membership is positional and complete', () => {
    const levels = fixture.clusterLevels ?? []
    expect(levels.map(level => level.level)).toEqual([0, 1])

    for (const level of levels) {
      expect(level.membership).toHaveLength(fixture.nodes.length)
      const known = new Set(level.clusters.map(cluster => cluster.clusterId))
      for (const clusterId of level.membership) expect(known.has(clusterId)).toBe(true)
      // sizes recount from membership
      const counts = new Map<number, number>()
      level.membership.forEach(clusterId => counts.set(clusterId, (counts.get(clusterId) ?? 0) + 1))
      for (const cluster of level.clusters) {
        expect(cluster.size).toBe(counts.get(cluster.clusterId))
        expect(cluster.label.length).toBeGreaterThan(0)
      }
    }
  })

  it('level-0 parents agree with level-1 membership, node by node', () => {
    const [fine, coarse] = fixture.clusterLevels ?? []
    const parentOf = new Map(fine.clusters.map(cluster => [cluster.clusterId, cluster.parentClusterId]))
    fine.membership.forEach((fineId, index) => {
      expect(parentOf.get(fineId)).toBe(coarse.membership[index])
    })
    // the coarsest level names no parents
    for (const cluster of coarse.clusters) expect(cluster.parentClusterId).toBeUndefined()
  })

  it('builds fresh objects on every call (fixture contract)', () => {
    const again = buildCourtListenerFixture()
    expect(again).toEqual(fixture)
    expect(again.nodes[0]).not.toBe(fixture.nodes[0])
    expect(again.links[0]).not.toBe(fixture.links[0])
    expect(again.clusterLevels?.[0].membership).not.toBe(fixture.clusterLevels?.[0].membership)
    expect(again.clusterLevels?.[0].clusters[0]).not.toBe(fixture.clusterLevels?.[0].clusters[0])
  })

  it('has no expander and no expansion nodes: this world pages nothing', () => {
    for (const node of fixture.nodes) {
      expect(node.expansionKind).toBeUndefined()
      expect(node.id.startsWith('__expand__:')).toBe(false)
    }
  })
})
