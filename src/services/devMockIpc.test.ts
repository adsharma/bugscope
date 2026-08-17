// Characterization tests for browser fixture mode: the database picker is the
// scale picker, and every db-scoped command has to answer against the selected rung.
//
// The 5k and 50k rungs are deliberately NOT built here — the ladder's contracts are
// covered by src/fixtures/syntheticGraphs.test.ts, and this file only needs to prove
// the routing. Building 50k nodes to assert a route would cost 200ms for nothing.
// The 15k rung is the one exception: it is the id that moved when Thicc was inserted,
// so its route is worth ~50ms of generation to pin.

import { describe, expect, it } from 'vitest'
import { FIXTURE_DATABASES, fixtureGraphFor, mockInvoke } from './devMockIpc.ts'
import { FIXTURE_EXPANDER_PARENT_ID } from '../fixtures/graphFixtures.ts'
import type { Database, GraphData, GraphNode, LlmClusterNameResult } from '../types/graph.ts'

const SMALL = 0
const MEDIUM = 1
const THICC = 3

describe('fixture mode — the database ladder', () => {
  it('serves six databases, ids 0-5, in scale order, starting on the small rung', async () => {
    const databases = await mockInvoke<Database[]>('get_databases')
    expect(databases.map(database => database.id)).toEqual([0, 1, 2, 3, 4, 5])
    expect(databases.map(database => database.name)).toEqual([
      'Fixture — Small (25)',
      'Fixture — Medium (500)',
      'Fixture — Large (5k)',
      'Fixture — Thicc (15k)',
      'Fixture — Massive (50k)',
      'CourtListener — Citation core (3k)',
    ])
    expect(await mockInvoke<number>('get_initial_database_id')).toBe(0)
  })

  it('serves a distinct graph per database', async () => {
    const small = await mockInvoke<GraphData>('get_graph', { id: SMALL })
    const medium = await mockInvoke<GraphData>('get_graph', { id: MEDIUM })

    expect(small.nodes.length).toBe(25)
    expect(medium.nodes.length).toBe(501)
    expect(small.nodes[0].id).not.toBe(medium.nodes[0].id)
  })

  it('routes the renumbered thicc id to the 15k rung', async () => {
    const thicc = await mockInvoke<GraphData>('get_graph', { id: THICC })
    expect(thicc.nodes.length).toBe(15_000)
    expect(thicc).not.toBe(await mockInvoke<GraphData>('get_graph', { id: MEDIUM }))
  })

  it('memoizes each rung, so the same database keeps the same world', async () => {
    const first = await mockInvoke<GraphData>('get_graph', { id: MEDIUM })
    const second = await mockInvoke<GraphData>('get_graph', { id: MEDIUM })
    const viaQuery = await mockInvoke<GraphData>('execute_query', { id: MEDIUM, query: 'MATCH (n) RETURN n' })

    expect(second).toBe(first)
    expect(viaQuery).toBe(first)
    expect(fixtureGraphFor(MEDIUM)).toBe(first)
    // and the same holds for the rung that was inserted mid-ladder
    expect(await mockInvoke<GraphData>('get_graph', { id: THICC })).toBe(fixtureGraphFor(THICC))
  })

  it('falls back to the small rung for an unknown database id', async () => {
    const unknown = await mockInvoke<GraphData>('get_graph', { id: 99 })
    expect(unknown).toBe(fixtureGraphFor(SMALL))
  })

  it('serves the one schema graph regardless of the selected database', async () => {
    const fromSmall = await mockInvoke<GraphData>('get_schema_graph', { id: SMALL })
    const fromMedium = await mockInvoke<GraphData>('get_schema_graph', { id: MEDIUM })
    expect(fromMedium.nodes.map(node => node.id)).toEqual(fromSmall.nodes.map(node => node.id))
  })
})

describe('fixture mode — search', () => {
  it('searches the selected database, not always the small one', async () => {
    const smallHits = await mockInvoke<GraphNode[]>('search_nodes', { id: SMALL, query: 'crash' })
    const mediumHits = await mockInvoke<GraphNode[]>('search_nodes', { id: MEDIUM, query: 'issue' })

    expect(smallHits.length).toBeGreaterThan(0)
    expect(smallHits.every(node => node.id.startsWith('t'))).toBe(false)
    expect(mediumHits.length).toBeGreaterThan(0)
    expect(mediumHits.every(node => node.id.startsWith('t'))).toBe(true)
    // "crash" is small-fixture vocabulary; the synthetic rung must not fake a hit.
    expect(await mockInvoke<GraphNode[]>('search_nodes', { id: MEDIUM, query: 'crash on launch' })).toEqual([])
  })

  it('caps results and never returns an expander', async () => {
    const hits = await mockInvoke<GraphNode[]>('search_nodes', { id: MEDIUM, query: 'e' })
    expect(hits.length).toBe(25)
    expect(hits.some(node => node.id.startsWith('__expand__:'))).toBe(false)
  })

  it('returns nothing for a blank query', async () => {
    expect(await mockInvoke<GraphNode[]>('search_nodes', { id: MEDIUM, query: '   ' })).toEqual([])
  })
})

describe('fixture mode — neighborhood', () => {
  it('cuts the neighborhood out of the selected database, focus node first', async () => {
    const medium = fixtureGraphFor(MEDIUM)
    const focus = medium.nodes[0]
    const result = await mockInvoke<GraphData>('get_node_neighborhood', { id: MEDIUM, nodeId: focus.id })

    expect(result.nodes[0].id).toBe(focus.id)
    expect(result.nodes.length).toBeGreaterThan(1)
    expect(result.nodes.length).toBeLessThan(medium.nodes.length)
    expect(result.nodes.every(node => medium.nodes.includes(node))).toBe(true)
  })

  it('re-slices membership positionally at every level', async () => {
    const medium = fixtureGraphFor(MEDIUM)
    const focus = medium.nodes[0]
    const result = await mockInvoke<GraphData>('get_node_neighborhood', { id: MEDIUM, nodeId: focus.id })
    const sourceLevels = medium.clusterLevels ?? []
    const indexById = new Map(medium.nodes.map((node, index) => [node.id, index]))

    expect(result.clusterLevels?.length).toBe(sourceLevels.length)
    result.clusterLevels?.forEach((level, levelIndex) => {
      expect(level.membership.length).toBe(result.nodes.length)
      result.nodes.forEach((node, position) => {
        expect(level.membership[position]).toBe(
          sourceLevels[levelIndex].membership[indexById.get(node.id) as number],
        )
      })
      const counts = new Map<number, number>()
      level.membership.forEach(clusterId => counts.set(clusterId, (counts.get(clusterId) ?? 0) + 1))
      level.clusters.forEach(cluster => expect(cluster.size).toBe(counts.get(cluster.clusterId)))
    })
  })

  it('still works on the small rung', async () => {
    const result = await mockInvoke<GraphData>('get_node_neighborhood', { id: SMALL, nodeId: '1:1' })
    expect(result.nodes[0].id).toBe('1:1')
    expect(result.nodes.map(node => node.id)).toContain('1:0')
  })
})

describe('fixture mode — expansion', () => {
  it('pages the small rung, appending nodes and extending membership positionally', async () => {
    const before = fixtureGraphFor(SMALL)
    const after = await mockInvoke<GraphData>('expand_node', {
      id: SMALL,
      nodeId: FIXTURE_EXPANDER_PARENT_ID,
      offset: 12,
    })

    expect(after.nodes.length).toBe(before.nodes.length + 3) // -1 expander, +3 nodes, +1 expander
    expect(after.nodes.map(node => node.id)).toContain('9:12')
    after.clusterLevels?.forEach(level => expect(level.membership.length).toBe(after.nodes.length))
  })

  it('pages the medium rung the same way, in the synthetic id namespace', async () => {
    const medium = fixtureGraphFor(MEDIUM)
    const expander = medium.nodes.find(node => node.expansionKind === 'node')
    if (!expander) throw new Error('medium fixture lost its expander')

    const after = await mockInvoke<GraphData>('expand_node', {
      id: MEDIUM,
      nodeId: expander.expandNodeId,
      offset: expander.offset,
    })

    const added = after.nodes.filter(node => node.id.startsWith('t9:'))
    expect(added).toHaveLength(3)
    expect(after.nodes.some(node => node.id === expander.id)).toBe(false)
    // 12 hidden - 3 shown = a smaller expander, at the advanced offset
    const nextExpander = after.nodes.find(node => node.expansionKind === 'node')
    expect(nextExpander?.hiddenCount).toBe(9)
    expect(nextExpander?.offset).toBe((expander.offset ?? 0) + 3)

    const parentIndex = medium.nodes.findIndex(node => node.id === expander.expandNodeId)
    after.clusterLevels?.forEach((level, levelIndex) => {
      expect(level.membership.length).toBe(after.nodes.length)
      const parentCluster = (medium.clusterLevels ?? [])[levelIndex].membership[parentIndex]
      added.forEach(node => {
        expect(level.membership[after.nodes.indexOf(node)]).toBe(parentCluster)
      })
    })
  })

  it('rejects informatively on rungs that have no expander', async () => {
    await expect(mockInvoke('expand_node', { id: 2, nodeId: 't11:1', offset: 0 }))
      .rejects.toThrow(/no expander node/)
  })
})

describe('fixture mode — the rest of the bridge', () => {
  it('never names clusters', async () => {
    expect(await mockInvoke<LlmClusterNameResult[]>('name_visible_clusters', { id: MEDIUM })).toEqual([])
  })

  it('rejects the filesystem commands with a pointer to the desktop app', async () => {
    await expect(mockInvoke('get_directories', { path: '/' })).rejects.toThrow(/npm run dev/)
    await expect(mockInvoke('add_database', { filePath: '/x.lbdb' })).rejects.toThrow(/Tauri desktop app/)
  })

  it('rejects an unknown command with the list of the ones it has', async () => {
    await expect(mockInvoke('teleport')).rejects.toThrow(/Supported commands: get_databases/)
  })
})

describe('fixture mode — the ladder is what the picker offers', () => {
  it('names every rung with its node count', () => {
    expect(FIXTURE_DATABASES).toHaveLength(6)
    FIXTURE_DATABASES.forEach(database => {
      // Synthetic rungs say "Fixture"; the one real database names its source instead.
      expect(database.name).toMatch(/^(Fixture|CourtListener) — .+ \(\d+k?\)$/)
      expect(database.relativePath.endsWith('.lbug')).toBe(true)
    })
    // Ids are positional and unique — the picker's rows can never collide.
    expect(new Set(FIXTURE_DATABASES.map(database => database.id)).size).toBe(FIXTURE_DATABASES.length)
    expect(new Set(FIXTURE_DATABASES.map(database => database.path)).size).toBe(FIXTURE_DATABASES.length)
  })
})
