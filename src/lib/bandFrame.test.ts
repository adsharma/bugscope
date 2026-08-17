import { describe, it, expect } from 'vitest'
import type { GraphNode, NormalizedGraphData } from '../types/graph.ts'
import { buildClusterBandGraph, getClusterNodeId } from '../graph/clusters.ts'
import { buildGenealogy } from '../graph/genealogy.ts'
import { normalizeGraphData } from '../graph/normalize.ts'
import { buildIndex } from './sage/force/core/graph.ts'
import { quantizeMix } from './colorMix.ts'
import type { MutableEdgeStyle } from './drillTransition.ts'
import { toBandForceInput } from './forceSeam.ts'
import type { MutablePosition } from './forceSeam.ts'
import { GOLDEN_ANGLE, buildWarmSeed } from './warmSeed.ts'
import {
  applyBandEdgeFrame,
  applyBandFrame,
  bandClickTarget,
  bandEdgeSides,
  bandWeightOf,
  buildBandPlan,
  fillBandCoarseTargets,
} from './bandFrame.ts'
import type { BandChannels, BandPlan } from './bandFrame.ts'
import { FIXTURE_EXPANDER_ID, buildClusteredGraphFixture } from '../fixtures/graphFixtures.ts'

// NOTE: nothing here may import 'sigma' (or GraphView, which does). The sigma root entry
// evaluates WebGL2RenderingContext at module scope and throws in a node environment.

const STAGE = '#ffffff'

function node(id: string, over: Partial<GraphNode> = {}): GraphNode {
  return { id, name: id, label: 'Row', ...over }
}

const isCoarseAt = (level: number) => (id: string) => id.startsWith(`__cluster__:${level}:`)

/** A deterministic stand-in for App's getNodeSize: discs bigger than members, all distinct. */
function sizeOf(graphNode: GraphNode): number {
  if (graphNode.expansionKind === 'cluster') return 20 + (graphNode.community ?? 0)
  return 8
}

function colorOf(graphNode: GraphNode): string {
  if (graphNode.expansionKind === 'cluster') {
    return graphNode.colorKey?.startsWith('cluster:1:') ? '#113355' : '#22cc66'
  }
  return '#ff8800'
}

/** The fixture's level 1 <-> level 0 band, planned exactly the way GraphView plans it. */
function fixtureBand() {
  const source = normalizeGraphData(buildClusteredGraphFixture())
  const levels = source.clusterLevels ?? []
  const union = buildClusterBandGraph(source, levels, 1, 0)
  const input = toBandForceInput(union, isCoarseAt(1))
  const fineIds = buildIndex(input).ids
  const genealogy = buildGenealogy(source, levels)
  const plan = buildBandPlan({
    union,
    coarseLevel: 1,
    fineIds,
    ancestorsOf: genealogy.ancestorsOf,
    getNodeSize: sizeOf,
    colorOf,
  })
  return { source, levels, union, plan }
}

function emptyChannels(): BandChannels {
  return { sizeById: new Map(), colorById: new Map(), weightById: new Map() }
}

/** Fresh attribute objects for every union node, plus a spread of kernel positions for the fine
 *  stratum (one point per fine dense slot, deliberately not symmetric about any axis). */
function frameInputs(union: NormalizedGraphData, plan: BandPlan) {
  const attrsById = new Map<string, MutablePosition>(
    union.nodes.map(item => [item.id, { x: 0, y: 0 }]),
  )
  const positions = new Float32Array(plan.fineIds.length * 2)
  for (let i = 0; i < plan.fineIds.length; i++) {
    positions[2 * i] = 10 + i * 7
    positions[2 * i + 1] = -3 + i * 5
  }
  const surfaceIndex = new Map(union.nodes.map((item, index) => [item.id, index] as const))
  return {
    attrsById,
    positions,
    channels: emptyChannels(),
    basisMul: new Float32Array(union.nodes.length),
    surfaceIndexOf: (id: string) => surfaceIndex.get(id) ?? -1,
  }
}

describe('buildBandPlan', () => {
  it('collects the coarse stratum in union order and pairs each fine slot with its parent', () => {
    const { plan } = fixtureBand()

    expect(plan.coarseIds).toEqual(['__cluster__:1:0', '__cluster__:1:1'])
    // fineIds are the kernel's lexical order; level-0 clusters 0..2 belong to level-1 cluster 0,
    // 3..5 to cluster 1 (the fixture's LEVEL_0_TO_LEVEL_1).
    expect(plan.fineIds).toEqual([0, 1, 2, 3, 4, 5].map(id => getClusterNodeId(0, id)))
    expect([...plan.parentIndex]).toEqual([0, 0, 0, 1, 1, 1])
  })

  it('indexes both strata by id — the membership tests are lookups, not scans (T5)', () => {
    const { plan } = fixtureBand()
    // The two maps must be exact restatements of the two arrays, or the midpoint law changes its
    // answers. (They exist because `bandWeightOf` runs from the drag's moveBody handler, once per
    // mousemove, and `Array.includes` over 15,000 ids there is a linear scan inside an event.)
    expect(plan.coarseIndexById.size).toBe(plan.coarseIds.length)
    expect(plan.fineIndexById.size).toBe(plan.fineIds.length)
    plan.coarseIds.forEach((id, index) => expect(plan.coarseIndexById.get(id)).toBe(index))
    plan.fineIds.forEach((id, index) => expect(plan.fineIndexById.get(id)).toBe(index))
    expect(plan.coarseIndexById.has('not-in-this-band')).toBe(false)
    expect(plan.fineIndexById.has('not-in-this-band')).toBe(false)
  })

  it('resolves the expander of a leaf band through its parent node to that node cluster', () => {
    const source = normalizeGraphData(buildClusteredGraphFixture())
    const levels = source.clusterLevels ?? []
    const union = buildClusterBandGraph(source, levels, 0, -1)
    const input = toBandForceInput(union, isCoarseAt(0))
    const fineIds = buildIndex(input).ids
    const plan = buildBandPlan({
      union,
      coarseLevel: 0,
      fineIds,
      ancestorsOf: buildGenealogy(source, levels).ancestorsOf,
      getNodeSize: sizeOf,
      colorOf,
    })

    const expanderSlot = plan.fineIds.indexOf(FIXTURE_EXPANDER_ID)
    expect(expanderSlot).toBeGreaterThanOrEqual(0)
    // The expander hangs off node 1:0, which lives in level-0 cluster 0.
    expect(plan.coarseIds[plan.parentIndex[expanderSlot]]).toBe(getClusterNodeId(0, 0))
    // …and no fine node of this fixture is an orphan.
    expect([...plan.parentIndex].every(index => index >= 0)).toBe(true)
  })

  it('marks a fine node with no coarse ancestor on screen as an orphan, colour fade skipped', () => {
    const union: NormalizedGraphData = {
      nodes: [node('__cluster__:1:0', { expansionKind: 'cluster', community: 0 }), node('a'), node('b')],
      links: [],
    }
    const plan = buildBandPlan({
      union,
      coarseLevel: 1,
      fineIds: ['a', 'b'],
      ancestorsOf: id => (id === 'a' ? ['__cluster__:1:0'] : []),
      getNodeSize: sizeOf,
      colorOf,
    })

    expect([...plan.parentIndex]).toEqual([0, -1])
    expect(plan.fineFromColor[1]).toBe('')
  })

  it('skips the colour fade when parent and child would fade between identical colours', () => {
    const union: NormalizedGraphData = {
      nodes: [node('__cluster__:1:0', { expansionKind: 'cluster' }), node('a')],
      links: [],
    }
    const plan = buildBandPlan({
      union,
      coarseLevel: 1,
      fineIds: ['a'],
      ancestorsOf: () => ['__cluster__:1:0'],
      getNodeSize: sizeOf,
      colorOf: () => '#ababab',
    })

    expect(plan.fineFromColor).toEqual([''])
  })
})

describe('applyBandFrame — sizes and weights', () => {
  it('holds the two-strata weight identity: each family sums to one picture at every p', () => {
    const { union, plan } = fixtureBand()
    const inputs = frameInputs(union, plan)

    for (const p of [0, 0.156, 0.5, 0.844, 1]) {
      applyBandFrame({ plan, ...inputs, p, lastColorQ: -1 })
      for (let i = 0; i < plan.fineIds.length; i++) {
        const parent = plan.coarseIds[plan.parentIndex[i]]
        const fineWeight = inputs.channels.weightById.get(plan.fineIds[i]) ?? -1
        const coarseWeight = inputs.channels.weightById.get(parent) ?? -1
        expect(fineWeight + coarseWeight).toBeCloseTo(1, 10)
        expect(inputs.channels.sizeById.get(plan.fineIds[i])).toBeCloseTo(plan.fineBaseSize[i] * p, 6)
      }
      for (let j = 0; j < plan.coarseIds.length; j++) {
        expect(inputs.channels.sizeById.get(plan.coarseIds[j])).toBeCloseTo(plan.coarseBaseSize[j] * (1 - p), 6)
      }
    }
  })

  it('reproduces the FINE plateau exactly at p = 1: true positions, base sizes, coarse at 0', () => {
    const { union, plan } = fixtureBand()
    const inputs = frameInputs(union, plan)
    applyBandFrame({ plan, ...inputs, p: 1, lastColorQ: -1 })

    for (let i = 0; i < plan.fineIds.length; i++) {
      const attrs = inputs.attrsById.get(plan.fineIds[i])!
      expect(attrs.x).toBeCloseTo(inputs.positions[2 * i], 6)
      expect(attrs.y).toBeCloseTo(inputs.positions[2 * i + 1], 6)
      expect(inputs.channels.sizeById.get(plan.fineIds[i])).toBeCloseTo(plan.fineBaseSize[i], 10)
    }
    for (const id of plan.coarseIds) {
      expect(inputs.channels.sizeById.get(id)).toBe(0)
    }
  })

  it('reproduces the COARSE plateau at p = 0: everything at the centroid, fine at size 0', () => {
    const { union, plan } = fixtureBand()
    const inputs = frameInputs(union, plan)
    applyBandFrame({ plan, ...inputs, p: 0, lastColorQ: -1 })

    for (let i = 0; i < plan.fineIds.length; i++) {
      const j = plan.parentIndex[i]
      const attrs = inputs.attrsById.get(plan.fineIds[i])!
      expect(attrs.x).toBeCloseTo(plan.centroids[2 * j], 6)
      expect(attrs.y).toBeCloseTo(plan.centroids[2 * j + 1], 6)
      expect(inputs.channels.sizeById.get(plan.fineIds[i])).toBe(0)
    }
    for (let j = 0; j < plan.coarseIds.length; j++) {
      expect(inputs.channels.sizeById.get(plan.coarseIds[j])).toBeCloseTo(plan.coarseBaseSize[j], 10)
    }
  })

  it('clamps p to the unit interval and reads garbage as the coarse side', () => {
    const { union, plan } = fixtureBand()
    const inputs = frameInputs(union, plan)

    applyBandFrame({ plan, ...inputs, p: 7, lastColorQ: -1 })
    expect(inputs.channels.weightById.get(plan.fineIds[0])).toBe(1)
    applyBandFrame({ plan, ...inputs, p: Number.NaN, lastColorQ: -1 })
    expect(inputs.channels.weightById.get(plan.fineIds[0])).toBe(0)
    expect(inputs.channels.weightById.get(plan.coarseIds[0])).toBe(1)
  })
})

describe('applyBandFrame — geometry', () => {
  it('draws each coarse disc at the plain mean of its members TRUE kernel positions', () => {
    const { union, plan } = fixtureBand()
    const inputs = frameInputs(union, plan)
    applyBandFrame({ plan, ...inputs, p: 0.37, lastColorQ: -1 })

    for (let j = 0; j < plan.coarseIds.length; j++) {
      let sx = 0, sy = 0, count = 0
      for (let i = 0; i < plan.fineIds.length; i++) {
        if (plan.parentIndex[i] !== j) continue
        sx += inputs.positions[2 * i]
        sy += inputs.positions[2 * i + 1]
        count += 1
      }
      const attrs = inputs.attrsById.get(plan.coarseIds[j])!
      expect(attrs.x).toBeCloseTo(sx / count, 6)
      expect(attrs.y).toBeCloseTo(sy / count, 6)
    }
  })

  it('marries each child from the centroid toward its truth by RAW p, monotonically', () => {
    const { union, plan } = fixtureBand()
    const inputs = frameInputs(union, plan)
    const slot = 2
    const centroidDistance: number[] = []
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      applyBandFrame({ plan, ...inputs, p, lastColorQ: -1 })
      const j = plan.parentIndex[slot]
      const attrs = inputs.attrsById.get(plan.fineIds[slot])!
      const dx = inputs.positions[2 * slot] - plan.centroids[2 * j]
      const dy = inputs.positions[2 * slot + 1] - plan.centroids[2 * j + 1]
      // The lerp is exact: centroid + (true − centroid)·p, no easing curve on top.
      expect(attrs.x).toBeCloseTo(plan.centroids[2 * j] + dx * p, 6)
      expect(attrs.y).toBeCloseTo(plan.centroids[2 * j + 1] + dy * p, 6)
      centroidDistance.push(Math.hypot(attrs.x - plan.centroids[2 * j], attrs.y - plan.centroids[2 * j + 1]))
    }
    for (let step = 1; step < centroidDistance.length; step++) {
      expect(centroidDistance[step]).toBeGreaterThanOrEqual(centroidDistance[step - 1])
    }
  })

  it('draws an orphan at its true kernel position with weight p', () => {
    const union: NormalizedGraphData = {
      nodes: [node('__cluster__:1:0', { expansionKind: 'cluster' }), node('a'), node('b')],
      links: [],
    }
    const plan = buildBandPlan({
      union,
      coarseLevel: 1,
      fineIds: ['a', 'b'],
      ancestorsOf: id => (id === 'a' ? ['__cluster__:1:0'] : []),
      getNodeSize: sizeOf,
      colorOf,
    })
    const inputs = frameInputs(union, plan)
    applyBandFrame({ plan, ...inputs, p: 0.3, lastColorQ: -1 })

    const orphan = inputs.attrsById.get('b')!
    expect(orphan.x).toBeCloseTo(inputs.positions[2], 6)
    expect(orphan.y).toBeCloseTo(inputs.positions[3], 6)
    expect(inputs.channels.weightById.get('b')).toBeCloseTo(0.3, 10)
  })

  it('leaves a disc with no live members where it is drawn instead of snapping to the origin', () => {
    const union: NormalizedGraphData = {
      nodes: [
        node('__cluster__:1:0', { expansionKind: 'cluster' }),
        node('__cluster__:1:1', { expansionKind: 'cluster' }),
        node('a'),
      ],
      links: [],
    }
    const plan = buildBandPlan({
      union,
      coarseLevel: 1,
      fineIds: ['a'],
      ancestorsOf: () => ['__cluster__:1:0'],
      getNodeSize: sizeOf,
      colorOf,
    })
    const inputs = frameInputs(union, plan)
    const empty = inputs.attrsById.get('__cluster__:1:1')!
    empty.x = 42
    empty.y = -17
    applyBandFrame({ plan, ...inputs, p: 0.5, lastColorQ: -1 })

    expect(empty.x).toBe(42)
    expect(empty.y).toBe(-17)
  })

  it('puts the golden-ring seed family centroid within ring·1.073/n of the parent (the probe)', () => {
    // A band mounted from its coarse plateau seeds every family on a golden-angle ring around the
    // parent (lib/warmSeed.ts). The mean of n such points is within (ring/n)·|Σe^{ijθ}| of the
    // parent, and for the golden angle |Σ| ≤ 1/|sin(θ/2)| ≈ 1.0729 — so from frame one the disc
    // is drawn within ring·1.073/n of where the eye left it.
    const parent = { x: 10, y: -4 }
    for (const n of [2, 3, 5, 8]) {
      const childIds = Array.from({ length: n }, (_, i) => `c${i}`)
      const seed = buildWarmSeed({
        ids: childIds,
        drawnById: new Map([['P', parent]]),
        parentById: new Map(childIds.map(id => [id, 'P'] as const)),
        ring: 6,
      })
      const union: NormalizedGraphData = {
        nodes: [
          node('__cluster__:1:0', { expansionKind: 'cluster' }),
          ...childIds.map(id => node(id)),
        ],
        links: [],
      }
      const plan = buildBandPlan({
        union,
        coarseLevel: 1,
        fineIds: [...childIds].sort(),
        ancestorsOf: () => ['__cluster__:1:0'],
        getNodeSize: sizeOf,
        colorOf,
      })
      const inputs = frameInputs(union, plan)
      for (let i = 0; i < plan.fineIds.length; i++) {
        const point = seed.get(plan.fineIds[i])!
        inputs.positions[2 * i] = point.x
        inputs.positions[2 * i + 1] = point.y
      }
      applyBandFrame({ plan, ...inputs, p: 0, lastColorQ: -1 })

      const drift = Math.hypot(plan.centroids[0] - parent.x, plan.centroids[1] - parent.y)
      expect(drift).toBeLessThanOrEqual((6 * 1.073) / n)
      // …and the closed form really is the bound the probe asserted.
      expect(1 / Math.abs(Math.sin(GOLDEN_ANGLE / 2))).toBeLessThan(1.073)
    }
  })
})

describe('applyBandFrame — colours and label weights', () => {
  it('fades each child from its parent colour at p=0 to its own at p=1', () => {
    const { union, plan } = fixtureBand()
    const inputs = frameInputs(union, plan)

    // The fixture band's children (level-0 discs, '#22cc66') fade from their level-1 parent's
    // colour ('#113355') to their own — exact at both endpoints.
    expect(plan.fineFromColor[0]).toBe('#113355')
    expect(plan.fineBaseColor[0]).toBe('#22cc66')
    applyBandFrame({ plan, ...inputs, p: 0, lastColorQ: -1 })
    expect(inputs.channels.colorById.get(plan.fineIds[0])).toBe('#113355')
    applyBandFrame({ plan, ...inputs, p: 1, lastColorQ: -1 })
    expect(inputs.channels.colorById.get(plan.fineIds[0])).toBe('#22cc66')
  })

  it('recomputes colours only when the quantized bucket moves — at most 17 buckets per sweep', () => {
    const { union, plan } = fixtureBand()
    const inputs = frameInputs(union, plan)

    let lastQ = -1
    let recomputes = 0
    for (let step = 0; step <= 200; step++) {
      const p = step / 200
      const q = applyBandFrame({ plan, ...inputs, p, lastColorQ: lastQ })
      expect(q).toBe(quantizeMix(p))
      if (q !== lastQ) recomputes += 1
      lastQ = q
    }
    expect(recomputes).toBeLessThanOrEqual(17)
    expect(recomputes).toBeGreaterThan(2)

    // Same bucket in, no write out: a sentinel planted in the map survives a same-bucket frame.
    inputs.channels.colorById.set(plan.fineIds[0], 'sentinel')
    const q = applyBandFrame({ plan, ...inputs, p: 1, lastColorQ: lastQ })
    expect(q).toBe(lastQ)
    expect(inputs.channels.colorById.get(plan.fineIds[0])).toBe('sentinel')
  })

  it('never enters the colour channel for a node whose fade endpoints are identical', () => {
    const union: NormalizedGraphData = {
      nodes: [node('__cluster__:1:0', { expansionKind: 'cluster' }), node('a')],
      links: [],
    }
    const plan = buildBandPlan({
      union,
      coarseLevel: 1,
      fineIds: ['a'],
      ancestorsOf: () => ['__cluster__:1:0'],
      getNodeSize: sizeOf,
      colorOf: () => '#ababab',
    })
    const inputs = frameInputs(union, plan)
    applyBandFrame({ plan, ...inputs, p: 0.5, lastColorQ: -1 })

    expect(inputs.channels.colorById.size).toBe(0)
  })

  it('fills basisMul with each node presence weight at its surface index', () => {
    const { union, plan } = fixtureBand()
    const inputs = frameInputs(union, plan)
    applyBandFrame({ plan, ...inputs, p: 0.844, lastColorQ: -1 })

    union.nodes.forEach((item, index) => {
      const expected = plan.coarseIds.includes(item.id) ? 1 - 0.844 : 0.844
      expect(inputs.basisMul[index]).toBeCloseTo(expected, 5)
    })
  })
})

describe('applyBandEdgeFrame', () => {
  const links = [
    { source: '__cluster__:1:0', target: '__cluster__:1:1', label: '2 edges' },
    { source: '__cluster__:0:2', target: '__cluster__:0:3', label: 'DEPENDS_ON' },
  ]
  const sides = bandEdgeSides(links, isCoarseAt(1))
  const baseColors = ['#ff0000', '#0000ff']
  const baseLabels = links.map(link => link.label)

  function freshAttrs(): MutableEdgeStyle[] {
    return links.map((link, index) => ({ color: baseColors[index], label: link.label, forceLabel: true }))
  }

  it('sides a band fixture coarse/fine by its endpoints', () => {
    expect(sides).toEqual(['coarse', 'fine'])
    const { union } = fixtureBand()
    const fixtureSides = bandEdgeSides(union.links, isCoarseAt(1))
    // The fixture band has 2 coarse aggregates then 7 fine ones, in graph order.
    expect(fixtureSides.filter(side => side === 'coarse')).toHaveLength(2)
    expect(fixtureSides.slice(0, 2)).toEqual(['coarse', 'coarse'])
    expect(fixtureSides.slice(2).every(side => side === 'fine')).toBe(true)
  })

  it('is exact at the endpoints: each stratum fully itself on its own plateau, stage on the other', () => {
    const at0 = freshAttrs()
    applyBandEdgeFrame(at0, sides, baseColors, baseLabels, STAGE, 0)
    expect(at0[0].color).toBe('#ff0000')
    expect(at0[1].color).toBe(STAGE)

    const at1 = freshAttrs()
    applyBandEdgeFrame(at1, sides, baseColors, baseLabels, STAGE, 1)
    expect(at1[0].color).toBe(STAGE)
    expect(at1[1].color).toBe('#0000ff')
  })

  it('restores labels across the 0.5 midpoint in BOTH directions, forceLabel following', () => {
    const attrs = freshAttrs()

    applyBandEdgeFrame(attrs, sides, baseColors, baseLabels, STAGE, 0.2)
    expect(attrs[0].label).toBe('2 edges')
    expect(attrs[0].forceLabel).toBe(true)
    expect(attrs[1].label).toBe('')
    expect(attrs[1].forceLabel).toBe(false)

    applyBandEdgeFrame(attrs, sides, baseColors, baseLabels, STAGE, 0.8)
    expect(attrs[0].label).toBe('')
    expect(attrs[0].forceLabel).toBe(false)
    expect(attrs[1].label).toBe('DEPENDS_ON')
    expect(attrs[1].forceLabel).toBe(true)

    // …and back again: the coarse label RETURNS, which applyEdgeFrame could never do.
    applyBandEdgeFrame(attrs, sides, baseColors, baseLabels, STAGE, 0.2)
    expect(attrs[0].label).toBe('2 edges')
    expect(attrs[0].forceLabel).toBe(true)
  })

  it('keeps forceLabel off for an edge whose base label is empty, even when dominant', () => {
    const attrs: MutableEdgeStyle[] = [{ color: '#ff0000', label: '', forceLabel: false }]
    applyBandEdgeFrame(attrs, ['fine'], ['#ff0000'], [''], STAGE, 1)
    expect(attrs[0].label).toBe('')
    expect(attrs[0].forceLabel).toBe(false)
  })
})

describe('fillBandCoarseTargets', () => {
  it('appends one target per disc after the offset — centroid position, channel size — reusing slots', () => {
    const { union, plan } = fixtureBand()
    const inputs = frameInputs(union, plan)
    applyBandFrame({ plan, ...inputs, p: 0.3, lastColorQ: -1 })

    const sentinel = { key: 'kernel-body', x: 1, y: 2, radius: 3, count: 1 }
    const recycled = { key: 'stale', x: 0, y: 0, radius: 9, count: 1 }
    const targets = [sentinel, recycled]
    const count = fillBandCoarseTargets(targets, 1, plan, inputs.channels)

    expect(count).toBe(1 + plan.coarseIds.length)
    expect(targets[0]).toBe(sentinel)                      // the kernel half is untouched
    expect(targets[1]).toBe(recycled)                      // slot object recycled, not replaced
    for (let j = 0; j < plan.coarseIds.length; j++) {
      const target = targets[1 + j]
      expect(target.key).toBe(plan.coarseIds[j])
      expect(target.x).toBeCloseTo(plan.centroids[2 * j], 10)
      expect(target.y).toBeCloseTo(plan.centroids[2 * j + 1], 10)
      expect(target.radius).toBeCloseTo(plan.coarseBaseSize[j] * 0.7, 5)
    }
  })
})

describe('bandWeightOf and bandClickTarget — the midpoint law', () => {
  const { plan } = fixtureBand()
  const fine = plan.fineIds[1]
  const coarse = plan.coarseIds[0]

  it('weights coarse 1-p, fine p, and anything else (a ghost) a full 1', () => {
    expect(bandWeightOf(coarse, plan, 0.3)).toBeCloseTo(0.7, 10)
    expect(bandWeightOf(fine, plan, 0.3)).toBeCloseTo(0.3, 10)
    expect(bandWeightOf('someone-else', plan, 0.3)).toBe(1)
  })

  it('routes clicks by dominance: the table', () => {
    // fine, dominant -> itself; fine, sub-dominant -> its disc.
    expect(bandClickTarget(fine, plan, 0.5)).toBe(fine)
    expect(bandClickTarget(fine, plan, 0.9)).toBe(fine)
    expect(bandClickTarget(fine, plan, 0.4)).toBe(coarse)
    // coarse, dominant -> itself; coarse, sub-dominant -> swallowed (a ghost-in-progress).
    expect(bandClickTarget(coarse, plan, 0.4)).toBe(coarse)
    expect(bandClickTarget(coarse, plan, 0.5)).toBeNull()
    expect(bandClickTarget(coarse, plan, 0.9)).toBeNull()
    // outside the plan -> untouched.
    expect(bandClickTarget('someone-else', plan, 0.2)).toBe('someone-else')
  })

  it('swallows a sub-dominant orphan click (there is no disc to stand in for it)', () => {
    const union: NormalizedGraphData = {
      nodes: [node('a')],
      links: [],
    }
    const orphanPlan = buildBandPlan({
      union,
      coarseLevel: 1,
      fineIds: ['a'],
      ancestorsOf: () => [],
      getNodeSize: sizeOf,
      colorOf,
    })
    expect(bandClickTarget('a', orphanPlan, 0.2)).toBeNull()
    expect(bandClickTarget('a', orphanPlan, 0.8)).toBe('a')
  })
})
