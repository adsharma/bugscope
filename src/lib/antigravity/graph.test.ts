import { describe, it, expect } from 'vitest'
import type { GraphClusterLevel, NormalizedGraphData } from '../../types/graph.ts'
import { buildClusterLevelGraph, getClusterNodeId } from '../../graph/clusters.ts'
import { normalizeGraphData } from '../../graph/normalize.ts'
import { buildClusteredGraphFixture } from '../../fixtures/graphFixtures.ts'
import { MORE_NODE_LABEL, buildAntigravityGraph, buildFrontierChildren } from './graph.ts'
import { getMoreNodeId, isMoreNode } from './orbit.ts'

const fixture = (): NormalizedGraphData => normalizeGraphData(buildClusteredGraphFixture())
const levelsOf = (graph: NormalizedGraphData): GraphClusterLevel[] => graph.clusterLevels ?? []

const L1_A = getClusterNodeId(1, 0)
const L1_B = getClusterNodeId(1, 1)
const L0 = (id: number) => getClusterNodeId(0, id)

const NOTHING = { committed: new Set<string>() }

/**
 * A synthetic hierarchy with one wildly overflowing cluster, for the paging pins: 25 real nodes,
 * all in level-0 cluster 0, which is the only child of level-1 cluster 0.
 */
function overflowing(count = 25): NormalizedGraphData {
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: `9:${String(i).padStart(2, '0')}`,
    name: `row ${i}`,
    label: 'Row',
  }))
  const levels: GraphClusterLevel[] = [
    { level: 0, membership: nodes.map(() => 0), clusters: [{ clusterId: 0, label: 'all', size: count }] },
    { level: 1, membership: nodes.map(() => 0), clusters: [{ clusterId: 0, label: 'root', size: count }] },
  ]
  return { nodes, links: [], clusterLevels: levels }
}

describe('buildFrontierChildren', () => {
  it('walks the membership hierarchy, coarse to fine to real', () => {
    const source = fixture()
    const childrenOf = buildFrontierChildren(source, levelsOf(source))
    expect(childrenOf(L1_A)).toEqual([L0(0), L0(1), L0(2)])
    expect(childrenOf(L1_B)).toEqual([L0(3), L0(4), L0(5)])
    expect(childrenOf(L0(2))).toEqual(['2:1', '2:2', '2:3'])
    expect(childrenOf('2:1')).toEqual([])                       // a real node contains nothing
    expect(childrenOf(getMoreNodeId(L1_A, 1))).toEqual([])       // pages come from paging, not here
    expect(childrenOf('nonsense')).toEqual([])
  })

  it('never places an expander node in anyone\'s children', () => {
    const source = fixture()
    const childrenOf = buildFrontierChildren(source, levelsOf(source))
    const everyChild = [L1_A, L1_B, ...Array.from({ length: 6 }, (_, i) => L0(i))].flatMap(id => [...childrenOf(id)])
    expect(everyChild.some(id => id.startsWith('__expand__:'))).toBe(false)
  })

  it('is sorted, so the walk cannot depend on membership order', () => {
    const source = fixture()
    const childrenOf = buildFrontierChildren(source, levelsOf(source))
    for (const parent of [L1_A, L1_B, L0(0), L0(4)]) {
      const children = [...childrenOf(parent)]
      expect(children).toEqual([...children].sort())
    }
  })
})

describe('buildAntigravityGraph', () => {
  it('SEEDS on the coarsest level, node for node', () => {
    const source = fixture()
    const levels = levelsOf(source)
    const frontier = buildClusterLevelGraph(source, levels, 1)
    const built = buildAntigravityGraph(source, levels, NOTHING)
    expect(built.graph.nodes.slice(0, frontier.nodes.length)).toEqual(frontier.nodes)
    expect(built.graph.links).toEqual(frontier.links)
    expect(frontier.nodes.map(node => node.id)).toEqual([L1_A, L1_B])
  })

  it('pre-spawns the children of every displayed body, dormant', () => {
    const source = fixture()
    const built = buildAntigravityGraph(source, levelsOf(source), NOTHING)
    expect([...built.dormantIds].sort()).toEqual([L0(0), L0(1), L0(2), L0(3), L0(4), L0(5)])
    expect(built.graph.nodes).toHaveLength(2 + 6)
    // ...and does NOT descend past a dormant body: no real nodes yet.
    expect(built.graph.nodes.some(node => node.id === '1:0')).toBe(false)
  })

  it('descends through a COMMITTED host, one generation further', () => {
    const source = fixture()
    const built = buildAntigravityGraph(source, levelsOf(source), { committed: new Set([L1_A]) })
    const ids = new Set(built.graph.nodes.map(node => node.id))
    // L1_A's children are displayed now, so THEIR children are spawned.
    expect(ids.has('1:0')).toBe(true)                            // a member of level-0 cluster 0
    expect(built.dormantIds.has('1:0')).toBe(true)
    expect(built.dormantIds.has(L0(0))).toBe(false)              // displayed, no longer dormant
    expect(built.dormantIds.has(L0(3))).toBe(true)               // the other branch is untouched
    expect(ids.has('3:0')).toBe(false)                           // ...so its members did not spawn
    expect(built.candidateIds.has(L0(0))).toBe(true)             // displayed AND has children
  })

  it('lists candidates: displayed bodies with a ring, and nothing else', () => {
    const source = fixture()
    const shut = buildAntigravityGraph(source, levelsOf(source), NOTHING)
    expect([...shut.candidateIds].sort()).toEqual([L1_A, L1_B])

    const open = buildAntigravityGraph(source, levelsOf(source), {
      committed: new Set([L1_A, L0(2)]),
    })
    expect(open.candidateIds.has(L0(2))).toBe(true)
    expect(open.candidateIds.has('2:1')).toBe(false)             // a real node has no ring
    for (const id of open.candidateIds) expect(open.dormantIds.has(id)).toBe(false)
  })

  it('keeps EDGES frontier-to-frontier: nothing spawned is ever an endpoint', () => {
    const source = fixture()
    const built = buildAntigravityGraph(source, levelsOf(source), {
      committed: new Set([L1_A, L0(0), L0(1), L0(2)]),
    })
    const spawned = new Set(built.graph.nodes.slice(2).map(node => node.id))
    expect(spawned.size).toBeGreaterThan(10)
    for (const link of built.graph.links) {
      expect(spawned.has(link.source)).toBe(false)
      expect(spawned.has(link.target)).toBe(false)
      expect(built.dormantIds.has(link.source)).toBe(false)
      expect(built.dormantIds.has(link.target)).toBe(false)
    }
  })

  it('GROWS MONOTONELY: committing only ever adds', () => {
    const source = fixture()
    const levels = levelsOf(source)
    const states = [
      new Set<string>(),
      new Set([L1_A]),
      new Set([L1_A, L0(0)]),
      new Set([L1_A, L0(0), L1_B]),
    ]
    let previous = new Set<string>()
    for (const committed of states) {
      const ids = new Set(buildAntigravityGraph(source, levels, { committed }).graph.nodes.map(node => node.id))
      for (const id of previous) expect(ids.has(id)).toBe(true)
      expect(ids.size).toBeGreaterThanOrEqual(previous.size)
      previous = ids
    }
  })

  it('never repeats an id, synthetics included', () => {
    const source = overflowing()
    const built = buildAntigravityGraph(source, levelsOf(source), {
      committed: new Set([getClusterNodeId(1, 0), getClusterNodeId(0, 0), getMoreNodeId(getClusterNodeId(0, 0), 1)]),
    })
    const ids = built.graph.nodes.map(node => node.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.some(isMoreNode)).toBe(true)
  })

  it('is deterministic', () => {
    const source = fixture()
    const levels = levelsOf(source)
    const state = { committed: new Set([L1_A, L0(1)]) }
    const a = buildAntigravityGraph(source, levels, state)
    const b = buildAntigravityGraph(source, levels, state)
    expect(a.graph.nodes).toEqual(b.graph.nodes)
    expect(a.graph.links).toEqual(b.graph.links)
    expect([...a.dormantIds]).toEqual([...b.dormantIds])
    expect(a.orbits.map(orbit => orbit.seats.map(seat => seat.id)))
      .toEqual(b.orbits.map(orbit => orbit.seats.map(seat => seat.id)))
  })

  it('builds a csr that matches the node and link arrays', () => {
    const source = fixture()
    const built = buildAntigravityGraph(source, levelsOf(source), NOTHING)
    expect(built.graph.csr?.indptr).toHaveLength(built.graph.nodes.length + 1)
    expect(built.graph.csr?.indices).toHaveLength(built.graph.links.length)
  })

  it('stamps spawned cluster bodies with the existing vocabulary', () => {
    const source = fixture()
    const built = buildAntigravityGraph(source, levelsOf(source), NOTHING)
    const spawned = built.graph.nodes.find(node => node.id === L0(2))!
    expect(spawned.label).toBe('Cluster L0')
    expect(spawned.expansionKind).toBe('cluster')
    expect(spawned.colorKey).toBe('cluster:0:2')
    expect(spawned.community).toBe(2)
    expect(spawned.hiddenCount).toBe(3)
  })

  it('stamps spawned real bodies with their level-0 cluster, like the leaf view', () => {
    const source = fixture()
    const built = buildAntigravityGraph(source, levelsOf(source), { committed: new Set([L1_A, L0(2)]) })
    const spawned = built.graph.nodes.find(node => node.id === '2:1')!
    expect(spawned.label).toBe('Component')
    expect(spawned.community).toBe(2)
    expect(spawned.colorKey).toBe('cluster:0:2')
    expect(spawned.name).toBe('parser')
  })

  it('hands back the orbits its own walk built', () => {
    const source = fixture()
    const built = buildAntigravityGraph(source, levelsOf(source), NOTHING)
    expect(built.orbits.map(orbit => orbit.hostId)).toEqual([L1_A, L1_B])
    expect(built.orbits[0].seats.map(seat => seat.id)).toEqual([L0(0), L0(1), L0(2)])
    // Every seat is a node in the graph.
    const ids = new Set(built.graph.nodes.map(node => node.id))
    for (const orbit of built.orbits) for (const seat of orbit.seats) expect(ids.has(seat.id)).toBe(true)
  })

  it('sizes the frontier by its packed subtree', () => {
    const source = fixture()
    const built = buildAntigravityGraph(source, levelsOf(source), NOTHING)
    expect(built.sizeOf('1:0')).toBe(1)                          // a leaf
    expect(built.sizeOf(L0(2))).toBeCloseTo(Math.sqrt(3) * 1.4, 12)
    expect(built.sizeOf(L1_A)).toBeGreaterThan(built.sizeOf(L0(2)))
  })
})

describe('overflow and paging', () => {
  const ROOT = getClusterNodeId(1, 0)
  const BUCKET = getClusterNodeId(0, 0)

  it('puts a "+N more" body on the ring when a parent overflows', () => {
    const source = overflowing(25)
    const built = buildAntigravityGraph(source, levelsOf(source), { committed: new Set([ROOT]) })
    const more = built.graph.nodes.find(node => isMoreNode(node.id))!
    expect(more.id).toBe(getMoreNodeId(BUCKET, 1))
    expect(more.label).toBe(MORE_NODE_LABEL)
    expect(more.name).toBe('+17 more')                           // 25 children, 8 seated
    expect(more.hiddenCount).toBe(17)
    expect(built.dormantIds.has(more.id)).toBe(true)
  })

  it('pages when the remainder itself is committed', () => {
    const source = overflowing(25)
    const levels = levelsOf(source)
    const page1 = getMoreNodeId(BUCKET, 1)
    const page2 = getMoreNodeId(BUCKET, 2)

    // Committing the bucket DISPLAYS its remainder, which — like any displayed body — pre-spawns
    // its own ring: the next eight children and a fresh remainder, all dormant. One generation,
    // no further: nothing from page 2's ring exists yet.
    const before = buildAntigravityGraph(source, levels, { committed: new Set([ROOT, BUCKET]) })
    expect(before.dormantIds.has(page1)).toBe(false)             // displayed
    expect(before.dormantIds.has('9:08')).toBe(true)             // page 1's first seat, dormant
    expect(before.dormantIds.has(page2)).toBe(true)
    expect(before.graph.nodes.some(node => node.id === '9:16')).toBe(false)

    // Committing page 1 displays those eight and spawns page 2's ring beneath them.
    const after = buildAntigravityGraph(source, levels, { committed: new Set([ROOT, BUCKET, page1]) })
    expect(after.dormantIds.has('9:08')).toBe(false)
    expect(after.dormantIds.has('9:16')).toBe(true)
    expect(after.graph.nodes.find(node => node.id === page2)!.name).toBe('+9 more')   // 25 − 8 − 8
    const orbit = after.orbits.find(item => item.hostId === page1)!
    expect(orbit.seats.filter(seat => !seat.isRemainder)).toHaveLength(8)
    expect(orbit.seats[0].id).toBe('9:08')
    expect(orbit.offset).toBe(8)
  })

  it('reaches every child through the chain, and the chain ends', () => {
    const source = overflowing(25)
    const levels = levelsOf(source)
    const committed = new Set([ROOT, BUCKET])
    for (let page = 1; page <= 5; page++) committed.add(getMoreNodeId(BUCKET, page))
    const built = buildAntigravityGraph(source, levels, { committed })
    const ids = new Set(built.graph.nodes.map(node => node.id))
    for (let i = 0; i < 25; i++) expect(ids.has(`9:${String(i).padStart(2, '0')}`)).toBe(true)
    // 25 = 8 + 8 + 9, so page 3 never exists.
    expect(ids.has(getMoreNodeId(BUCKET, 2))).toBe(true)
    expect(ids.has(getMoreNodeId(BUCKET, 3))).toBe(false)
  })

  it('respects a per-type capacity override', () => {
    const source = overflowing(25)
    const built = buildAntigravityGraph(source, levelsOf(source), {
      committed: new Set([ROOT]),
      capacity: { byType: { 'Cluster L0': 4 } },
    })
    const orbit = built.orbits.find(item => item.hostId === BUCKET)!
    expect(orbit.seats).toHaveLength(4)
    expect(orbit.remainderCount).toBe(22)
  })
})
