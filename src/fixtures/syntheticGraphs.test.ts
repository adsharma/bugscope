// Invariant tests for the synthetic graph ladder. Nothing here asserts on exact
// generated content (no snapshots): the graph is allowed to change shape, but the
// contracts the app reads it through are not.
//
// The big fixtures are built once in beforeAll and shared, so the whole file costs
// roughly one medium + one large + one thicc + one massive generation.

import { beforeAll, describe, expect, it } from 'vitest'
import {
  SYNTHETIC_GRAPH_PRESETS,
  buildSyntheticGraphFixture,
  findExpanderNode,
} from './syntheticGraphs.ts'
import { fixtureNodeIds } from './graphFixtures.ts'
import { makePCG } from '../lib/sage/force/core/prng.ts'
import type { GraphData, GraphLink } from '../types/graph.ts'

function endpoints(link: GraphLink): [string, string] {
  const source = typeof link.source === 'object' ? String(link.source.id) : link.source
  const target = typeof link.target === 'object' ? String(link.target.id) : link.target
  return [source, target]
}

function degreeByIndex(graph: GraphData): number[] {
  const indexById = new Map(graph.nodes.map((node, index) => [node.id, index]))
  const degrees = new Array<number>(graph.nodes.length).fill(0)
  graph.links.forEach(link => {
    const [source, target] = endpoints(link)
    const sourceIndex = indexById.get(source)
    const targetIndex = indexById.get(target)
    if (sourceIndex !== undefined) degrees[sourceIndex] += 1
    if (targetIndex !== undefined) degrees[targetIndex] += 1
  })
  return degrees
}

/** membership positionality at both levels, for the given node indexes. */
function expectPositionalMembership(graph: GraphData, indexes: number[]) {
  const [level0, level1] = graph.clusterLevels ?? []
  const parentOf = new Map(level0.clusters.map(cluster => [cluster.clusterId, cluster.parentClusterId]))
  const level1Ids = new Set(level1.clusters.map(cluster => cluster.clusterId))
  const level0Ids = new Set(level0.clusters.map(cluster => cluster.clusterId))

  indexes.forEach(index => {
    const node = graph.nodes[index]
    const fine = level0.membership[index]
    const coarse = level1.membership[index]

    expect(level0Ids.has(fine)).toBe(true)
    expect(level1Ids.has(coarse)).toBe(true)
    // level 1 is level 0's declared parent — the hierarchy agrees with the membership
    expect(parentOf.get(fine)).toBe(coarse)
    // real nodes also carry `community`, which must be their level-0 cluster
    if (node.expansionKind === undefined) expect(node.community).toBe(fine)
  })
}

let medium: GraphData
let large: GraphData
let thicc: GraphData
let massive: GraphData
let thiccBuildMs = 0
let massiveBuildMs = 0

beforeAll(() => {
  medium = buildSyntheticGraphFixture('medium')
  large = buildSyntheticGraphFixture('large')
  const thiccStarted = performance.now()
  thicc = buildSyntheticGraphFixture('thicc')
  thiccBuildMs = performance.now() - thiccStarted
  const started = performance.now()
  massive = buildSyntheticGraphFixture('massive')
  massiveBuildMs = performance.now() - started
})

describe('buildSyntheticGraphFixture — determinism', () => {
  it('builds deeply equal graphs from the same preset', () => {
    expect(buildSyntheticGraphFixture('medium')).toEqual(buildSyntheticGraphFixture('medium'))
  })

  it('builds a different graph from a different seed', () => {
    const reseeded = buildSyntheticGraphFixture({ ...SYNTHETIC_GRAPH_PRESETS.medium, seed: 7 })
    expect(reseeded.nodes.length).toBe(medium.nodes.length)
    expect(reseeded.clusterLevels?.[0].membership).not.toEqual(medium.clusterLevels?.[0].membership)
  })

  it('returns fresh objects, so a caller may mutate what it gets', () => {
    const first = buildSyntheticGraphFixture('medium')
    const second = buildSyntheticGraphFixture('medium')
    expect(first.nodes[0]).not.toBe(second.nodes[0])
  })
})

describe('buildSyntheticGraphFixture — preset shape', () => {
  it('emits the requested node counts (plus medium\'s single expander)', () => {
    expect(medium.nodes.length).toBe(SYNTHETIC_GRAPH_PRESETS.medium.nodeCount + 1)
    expect(large.nodes.length).toBe(SYNTHETIC_GRAPH_PRESETS.large.nodeCount)
    expect(thicc.nodes.length).toBe(SYNTHETIC_GRAPH_PRESETS.thicc.nodeCount)
    expect(massive.nodes.length).toBe(SYNTHETIC_GRAPH_PRESETS.massive.nodeCount)
  })

  it('places thicc between large and massive on every knob of the ladder', () => {
    const { large: below, thicc: rung, massive: above } = SYNTHETIC_GRAPH_PRESETS
    expect(rung.nodeCount).toBe(15_000)
    ;([
      'nodeCount',
      'level1ClusterCount',
      'level0ClusterCount',
      'crossL0EdgesPerNode',
      'crossL1EdgesPerNode',
    ] as const).forEach(knob => {
      expect(rung[knob]).toBeGreaterThan(below[knob])
      expect(rung[knob]).toBeLessThan(above[knob])
    })
    // Above medium the rungs carry no expander, so expand_node stays unreachable.
    expect(rung.expanderHiddenCount).toBe(0)
  })

  it('emits two cluster levels with the requested cluster counts', () => {
    const cases: Array<[GraphData, 'medium' | 'large' | 'thicc' | 'massive']> = [
      [medium, 'medium'],
      [large, 'large'],
      [thicc, 'thicc'],
      [massive, 'massive'],
    ]
    cases.forEach(([graph, preset]) => {
      const levels = graph.clusterLevels ?? []
      expect(levels.map(level => level.level)).toEqual([0, 1])
      expect(levels[0].clusters.length).toBe(SYNTHETIC_GRAPH_PRESETS[preset].level0ClusterCount)
      expect(levels[1].clusters.length).toBe(SYNTHETIC_GRAPH_PRESETS[preset].level1ClusterCount)
    })
  })

  it('wires roughly 2-4 edges per node at every rung', () => {
    const ratios = [medium, large, thicc, massive].map(graph => graph.links.length / graph.nodes.length)
    ratios.forEach(ratio => {
      expect(ratio).toBeGreaterThan(2)
      expect(ratio).toBeLessThan(4)
    })
  })

  it('never leaves a level-0 cluster empty', () => {
    const level0 = massive.clusterLevels?.[0]
    expect(level0?.clusters.every(cluster => cluster.size >= 4)).toBe(true)
  })
})

describe('buildSyntheticGraphFixture — membership contracts', () => {
  it('keeps membership positional over every node, at both levels (medium, exhaustive)', () => {
    const levels = medium.clusterLevels ?? []
    levels.forEach(level => expect(level.membership.length).toBe(medium.nodes.length))
    expectPositionalMembership(medium, medium.nodes.map((_, index) => index))
  })

  it('keeps membership positional at 15k and 50k (thicc/massive, PCG-sampled)', () => {
    ;[thicc, massive].forEach(graph => {
      const levels = graph.clusterLevels ?? []
      levels.forEach(level => expect(level.membership.length).toBe(graph.nodes.length))

      const pcg = makePCG(1234)
      const sample: number[] = []
      for (let draw = 0; draw < 500; draw += 1) {
        sample.push(Math.floor(pcg.float01() * graph.nodes.length))
      }
      expectPositionalMembership(graph, sample)
    })
  })

  it('declares cluster.size as the real member count at both levels', () => {
    ;[medium, large, thicc, massive].forEach(graph => {
      ;(graph.clusterLevels ?? []).forEach(level => {
        const counts = new Map<number, number>()
        level.membership.forEach(clusterId => counts.set(clusterId, (counts.get(clusterId) ?? 0) + 1))
        level.clusters.forEach(cluster => expect(cluster.size).toBe(counts.get(cluster.clusterId) ?? 0))
      })
    })
  })

  it('gives every level-0 cluster a parent that exists at level 1, and level 1 no parent', () => {
    ;[medium, large, thicc, massive].forEach(graph => {
      const [level0, level1] = graph.clusterLevels ?? []
      const level1Ids = new Set(level1.clusters.map(cluster => cluster.clusterId))
      level0.clusters.forEach(cluster => {
        expect(cluster.parentClusterId).toBeTypeOf('number')
        expect(level1Ids.has(cluster.parentClusterId as number)).toBe(true)
      })
      level1.clusters.forEach(cluster => expect(cluster.parentClusterId).toBeUndefined())
    })
  })

  it('interleaves cluster ids across node order instead of emitting sorted runs', () => {
    const membership = massive.clusterLevels?.[0].membership ?? []
    const sorted = [...membership].sort((a, b) => a - b)
    expect(membership).not.toEqual(sorted)
  })
})

describe('buildSyntheticGraphFixture — node and link integrity', () => {
  it('uses `t{tableId}:{rowid}` ids that are unique and never collide with the small fixture', () => {
    const smallIds = new Set(fixtureNodeIds())
    const seen = new Set<string>()
    medium.nodes.forEach(node => {
      expect(seen.has(node.id)).toBe(false)
      seen.add(node.id)
      expect(smallIds.has(node.id)).toBe(false)
      if (node.expansionKind === undefined) {
        expect(node.id).toMatch(/^t\d+:\d+$/)
        expect(node.id).toBe(`t${node.tableId}:${node.rowid}`)
      }
    })
    // and the big rungs' ids are unique, well-formed, and still disjoint from the
    // small fixture — counted rather than asserted per node, which would cost seconds.
    ;[thicc, massive].forEach(graph => {
      expect(new Set(graph.nodes.map(node => node.id)).size).toBe(graph.nodes.length)
      let malformed = 0
      let collisions = 0
      graph.nodes.forEach(node => {
        if (node.id !== `t${node.tableId}:${node.rowid}`) malformed += 1
        if (smallIds.has(node.id)) collisions += 1
      })
      expect({ malformed, collisions }).toEqual({ malformed: 0, collisions: 0 })
    })
  })

  it('resolves every link endpoint to a real node', () => {
    // Counted rather than asserted per link: 150k expect() calls cost seconds.
    ;[medium, large, thicc, massive].forEach(graph => {
      const ids = new Set(graph.nodes.map(node => node.id))
      let dangling = 0
      let selfLoops = 0
      graph.links.forEach(link => {
        const [source, target] = endpoints(link)
        if (!ids.has(source) || !ids.has(target)) dangling += 1
        if (source === target) selfLoops += 1
      })
      expect({ dangling, selfLoops }).toEqual({ dangling: 0, selfLoops: 0 })
    })
  })

  it('labels edges from a small relation vocabulary, so aggregates really collapse', () => {
    const labels = new Set(massive.links.map(link => link.label))
    expect(labels.size).toBeGreaterThan(1)
    expect(labels.size).toBeLessThanOrEqual(8)
  })

  it('gives every real node a name and 3 light properties', () => {
    const node = large.nodes[42]
    expect(node.name.length).toBeGreaterThan(0)
    expect(Object.keys(node.properties ?? {})).toHaveLength(3)
  })

  it('grows a hub tail: max degree is more than 3x the median', () => {
    ;[medium, large, thicc, massive].forEach(graph => {
      const degrees = degreeByIndex(graph).sort((a, b) => a - b)
      const median = degrees[Math.floor(degrees.length / 2)]
      const max = degrees[degrees.length - 1]
      expect(median).toBeGreaterThan(0)
      expect(max).toBeGreaterThan(median * 3)
    })
  })
})

describe('buildSyntheticGraphFixture — csr', () => {
  it('emits a csr consistent with the node and link arrays', () => {
    ;[medium, large, thicc, massive].forEach(graph => {
      const csr = graph.csr
      expect(csr?.indptr.length).toBe(graph.nodes.length + 1)
      expect(csr?.indices.length).toBe(graph.links.length)
      expect(csr?.edgeIds?.length).toBe(graph.links.length)
      expect(csr?.indptr[0]).toBe(0)
      expect(csr?.indptr[graph.nodes.length]).toBe(graph.links.length)
    })
  })

  it('keeps indptr non-decreasing and every index in range (massive)', () => {
    const csr = massive.csr
    if (!csr) throw new Error('massive fixture is missing its csr')
    let regressions = 0
    for (let index = 1; index < csr.indptr.length; index += 1) {
      if (csr.indptr[index] < csr.indptr[index - 1]) regressions += 1
    }
    expect(regressions).toBe(0)
    const outOfRange = csr.indices.filter(target => target < 0 || target >= massive.nodes.length)
    expect(outOfRange).toEqual([])
  })
})

describe('buildSyntheticGraphFixture — expanders', () => {
  it('wires medium\'s single expander to the id/link/membership contract', () => {
    const expanders = medium.nodes.filter(node => node.id.startsWith('__expand__:'))
    expect(expanders).toHaveLength(1)

    const expander = expanders[0]
    expect(expander.expansionKind).toBe('node')
    expect(expander.id).toBe(`__expand__:node:${expander.expandNodeId}:${expander.offset}`)
    expect(expander.hiddenCount).toBe(SYNTHETIC_GRAPH_PRESETS.medium.expanderHiddenCount)
    expect(expander.name).toBe(`+${SYNTHETIC_GRAPH_PRESETS.medium.expanderHiddenCount}`)

    const parentIndex = medium.nodes.findIndex(node => node.id === expander.expandNodeId)
    const expanderIndex = medium.nodes.indexOf(expander)
    expect(parentIndex).toBeGreaterThanOrEqual(0)
    // The expander is appended last and inherits its parent's clusters, positionally.
    expect(expanderIndex).toBe(medium.nodes.length - 1)
    ;(medium.clusterLevels ?? []).forEach(level => {
      expect(level.membership[expanderIndex]).toBe(level.membership[parentIndex])
    })

    const link = medium.links.find(item => endpoints(item)[1] === expander.id)
    expect(link).toBeDefined()
    expect(endpoints(link as GraphLink)[0]).toBe(expander.expandNodeId)
    expect(link?.label).toBe('more')
  })

  it('leaves every rung above medium with no expander at all, so expand_node is unreachable', () => {
    ;[large, thicc, massive].forEach(graph => {
      expect(findExpanderNode(graph)).toBeUndefined()
      expect(graph.nodes.some(node => node.id.startsWith('__expand__:'))).toBe(false)
    })
  })
})

describe('buildSyntheticGraphFixture — cost', () => {
  // Observed on an M-series laptop: ~120-200ms for 50k nodes / ~150k links, csr
  // included. The bound is deliberately loose — this is a "did generation go
  // quadratic" tripwire, not a benchmark.
  it('builds the 50k rung in well under two seconds', () => {
    expect(massiveBuildMs).toBeLessThan(2000)
  })

  // ~55ms for 15k nodes / ~43k links. Same tripwire, scaled: the 15k rung costs
  // roughly a third of the 50k one, which is what linear-in-nodes looks like.
  it('builds the 15k rung in well under a second', () => {
    expect(thiccBuildMs).toBeLessThan(1000)
  })

  it('rejects impossible option combinations instead of looping', () => {
    expect(() => buildSyntheticGraphFixture({ nodeCount: 10, level0ClusterCount: 20 })).toThrow(/at least/)
    expect(() => buildSyntheticGraphFixture({ level0ClusterCount: 2, level1ClusterCount: 6 })).toThrow(/level0ClusterCount/)
  })
})
