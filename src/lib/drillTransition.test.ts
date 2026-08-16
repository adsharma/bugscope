import { describe, it, expect } from 'vitest'
import type { GraphNode, NormalizedGraphLink } from '../types/graph.ts'
import { createFirstEncounterPalette, EDGE_COLOR_PALETTE } from '../graph/palette.ts'
import { COLOR_MIX_STEPS, mixHex } from './colorMix.ts'
import type { MutablePosition } from './forceSeam.ts'
import { KeyedTweenLayer } from './sage/field/lod/keyedTween.ts'
import type { TweenTarget } from './sage/field/lod/keyedTween.ts'
import {
  TRANSITION_EASE,
  TRANSITION_HIDE_BELOW,
  TRANSITION_MAX_FRAMES,
  TRANSITION_SIZE_EPSILON,
  applyColorFrame,
  applyEdgeFrame,
  applyTweenFrame,
  bboxSpan,
  buildColorFades,
  fillTweenTargets,
  isTransitionDone,
  seedTargets,
  stepEdgeMix,
  transitionOpts,
  unionLinks,
  unionNodes,
} from './drillTransition.ts'
import type { EdgeLifecycle, MutableEdgeStyle, OutgoingNode } from './drillTransition.ts'

const node = (id: string): GraphNode => ({ id, name: id, label: 'Bug' })
const out = (id: string, x: number, y: number, size = 10): OutgoingNode => ({ node: node(id), x, y, size })
const attrs = (entries: Array<[string, number, number]>): Map<string, MutablePosition> =>
  new Map(entries.map(([id, x, y]) => [id, { x, y }]))

describe('bboxSpan', () => {
  it('is the larger of the two dimensions', () => {
    expect(bboxSpan({ x: [-10, 10], y: [-2, 2] })).toBe(20)
    expect(bboxSpan({ x: [-1, 1], y: [-50, 50] })).toBe(100)
  })

  it('is 0 for no pinned frame at all', () => {
    expect(bboxSpan(null)).toBe(0)
  })
})

describe('transitionOpts', () => {
  it('turns BOTH spatial searches off exactly', () => {
    // Not "small": zero. nearestWithin starts its scan at bestD2 = r² and needs a strictly smaller
    // distance, so a radius of 0 can never match — whatever the geometry, whatever the scale.
    const opts = transitionOpts()
    expect(opts.adoptRadius).toBe(0)
    expect(opts.mergeRadius).toBe(0)
    expect(opts.ease).toBe(TRANSITION_EASE)
  })

  it('carries this swap own successor map', () => {
    const opts = transitionOpts(key => (key === 'a' ? 'b' : null))
    expect(opts.successorOf!('a')).toBe('b')
    expect(opts.successorOf!('z')).toBeNull()
  })
})

describe('unionNodes', () => {
  it('keeps incoming order first, then appends only the nodes that are leaving', () => {
    const next = [node('a'), node('b')]
    const outgoing = [out('b', 0, 0), out('c', 5, 5), out('d', 9, 9)]
    const { nodes, exitingIds } = unionNodes(next, outgoing)
    expect(nodes.map(n => n.id)).toEqual(['a', 'b', 'c', 'd'])
    // 'b' survives, so it is NOT exiting even though it appears in the outgoing picture.
    expect(exitingIds).toEqual(['c', 'd'])
  })

  it('collapses a duplicate outgoing id (an interrupted drill can name one twice)', () => {
    const { nodes, exitingIds } = unionNodes([node('a')], [out('c', 0, 0), out('c', 1, 1)])
    expect(nodes.map(n => n.id)).toEqual(['a', 'c'])
    expect(exitingIds).toEqual(['c'])
  })

  it('reports nothing exiting when the incoming graph covers the whole outgoing set', () => {
    const { nodes, exitingIds } = unionNodes([node('a'), node('b')], [out('a', 0, 0), out('b', 1, 1)])
    expect(nodes.map(n => n.id)).toEqual(['a', 'b'])
    expect(exitingIds).toEqual([])
  })
})

describe('unionLinks', () => {
  const link = (source: string, target: string, label = 'AFFECTS'): NormalizedGraphLink => ({ source, target, label })

  it('keeps every incoming link in order, then appends only what is leaving', () => {
    const next = [link('a', 'b'), link('b', 'c')]
    const outgoing = [link('b', 'c'), link('c', 'ghost')]
    const { links, kinds } = unionLinks(next, outgoing)
    expect(links.map(l => `${l.source}->${l.target}`)).toEqual(['a->b', 'b->c', 'c->ghost'])
    expect(kinds).toEqual(['enter', 'both', 'exit'])
    // The incoming objects are passed through, not copied: they are what the incoming graph draws.
    expect(links[0]).toBe(next[0])
  })

  it('deduplicates the outgoing tail, against the incoming set and against itself', () => {
    const { links, kinds } = unionLinks(
      [link('a', 'b')],
      [link('a', 'b'), link('x', 'y'), link('x', 'y')],
    )
    expect(links.length).toBe(2)
    expect(kinds).toEqual(['both', 'exit'])
  })

  it('treats a different LABEL between the same endpoints as a different edge', () => {
    const { kinds } = unionLinks([link('a', 'b', 'BLOCKS')], [link('a', 'b', 'AFFECTS')])
    expect(kinds).toEqual(['enter', 'exit'])
  })

  it('never drops a parallel incoming edge (it would pop back when the transition ends)', () => {
    const parallel = [link('a', 'b'), link('a', 'b')]
    expect(unionLinks(parallel, []).links.length).toBe(2)
  })

  it('assigns NO new palette key, so no edge colour can shift while a transition runs', () => {
    // The Phase-3 decision this protects: edge colours are baked at build time, in link order,
    // by a first-encounter palette. If assembling the union asked for a label neither picture had
    // already asked for, every later assignment would shift by one.
    const palette = createFirstEncounterPalette(EDGE_COLOR_PALETTE)
    const asked: string[] = []
    const record = (label: string) => { asked.push(label); return palette(label) }
    const incoming = [link('a', 'b', 'AFFECTS'), link('b', 'c', 'BLOCKS')]
    const outgoing = [link('c', 'd', 'OWNED_BY')]
    for (const l of [...incoming, ...outgoing]) record(l.label)     // both pictures already built
    const before = asked.length

    const { links } = unionLinks(incoming, outgoing)
    for (const l of links) record(l.label)                          // …now build the union
    const assignedByUnion = asked.slice(before).filter(label => !asked.slice(0, before).includes(label))
    expect(assignedByUnion).toEqual([])
  })
})

describe('applyEdgeFrame', () => {
  const stage = '#1a1a1a'
  const edge = (color: string, label = 'AFFECTS'): MutableEdgeStyle => ({ color, label, forceLabel: true })

  it('starts an entering edge AT the stage colour and resolves it to its own', () => {
    const attrs = [edge('#5a9bd5')]
    const kinds: EdgeLifecycle[] = ['enter']
    applyEdgeFrame(attrs, kinds, ['#5a9bd5'], stage, 0)
    expect(attrs[0].color).toBe(stage)
    applyEdgeFrame(attrs, kinds, ['#5a9bd5'], stage, 1)
    expect(attrs[0].color).toBe('#5a9bd5')
  })

  it('takes an exiting edge the other way, and drops its label immediately', () => {
    const attrs = [edge('#5a9bd5')]
    const kinds: EdgeLifecycle[] = ['exit']
    applyEdgeFrame(attrs, kinds, ['#5a9bd5'], stage, 0)
    expect(attrs[0].color).toBe('#5a9bd5')
    expect(attrs[0].label).toBe('')          // on the very first frame, not eased out
    expect(attrs[0].forceLabel).toBe(false)
    applyEdgeFrame(attrs, kinds, ['#5a9bd5'], stage, 1)
    expect(attrs[0].color).toBe(stage)
  })

  it('does not touch an edge that is in BOTH pictures', () => {
    const attrs = [edge('#5a9bd5')]
    applyEdgeFrame(attrs, ['both'], ['#5a9bd5'], stage, 0.5)
    expect(attrs[0]).toEqual({ color: '#5a9bd5', label: 'AFFECTS', forceLabel: true })
  })

  it('mixes from the BASE colour, not from whatever it wrote last frame', () => {
    const attrs = [edge('#5a9bd5')]
    const kinds: EdgeLifecycle[] = ['enter']
    for (const mix of [0, 0.25, 0.5]) applyEdgeFrame(attrs, kinds, ['#5a9bd5'], stage, mix)
    expect(attrs[0].color).toBe(mixHex(stage, '#5a9bd5', 0.5))
  })

  it('emits a BOUNDED set of colour strings over a whole transition', () => {
    // sigma memoizes every colour string it is handed, forever (FLOAT_COLOR_CACHE).
    const attrs = [edge('#5a9bd5')]
    const kinds: EdgeLifecycle[] = ['enter']
    const seen = new Set<string>()
    let mix = 0
    for (let frame = 0; frame < TRANSITION_MAX_FRAMES; frame++) {
      mix = stepEdgeMix(mix)
      applyEdgeFrame(attrs, kinds, ['#5a9bd5'], stage, mix)
      seen.add(attrs[0].color)
    }
    expect(seen.size).toBeLessThanOrEqual(COLOR_MIX_STEPS + 1)
    // …and it does actually arrive: the last frames are the edge own colour.
    expect(attrs[0].color).toBe('#5a9bd5')
  })
})

describe('buildColorFades / applyColorFrame', () => {
  // Two clusters and their children, in the colours the palette would give them.
  const RED = '#e15759'
  const BLUE = '#4e79a7'
  const GREEN = '#59a14f'
  const colors: Record<string, string> = {
    '__cluster__:1:0': RED, '__cluster__:1:1': BLUE,
    '__cluster__:0:0': GREEN, '__cluster__:0:5': BLUE,
  }
  const colorOf = (id: string) => colors[id]

  it('starts a newborn in its PARENT colour and resolves it to its own', () => {
    const fades = buildColorFades(new Map([['__cluster__:0:0', '__cluster__:1:0']]), new Map(), colorOf)
    const colorById = new Map<string, string>()
    applyColorFrame(fades, colorById, 0)
    expect(colorById.get('__cluster__:0:0')).toBe(RED)          // born looking like its parent
    applyColorFrame(fades, colorById, 1)
    expect(colorById.get('__cluster__:0:0')).toBe(GREEN)        // …and becomes itself
  })

  it('ends a ghost in its SUCCESSOR colour', () => {
    const fades = buildColorFades(new Map(), new Map([['__cluster__:0:0', '__cluster__:1:0']]), colorOf)
    const colorById = new Map<string, string>()
    applyColorFrame(fades, colorById, 0)
    expect(colorById.get('__cluster__:0:0')).toBe(GREEN)        // leaves as itself
    applyColorFrame(fades, colorById, 1)
    expect(colorById.get('__cluster__:0:0')).toBe(RED)          // …arriving as its successor
  })

  it('leaves a node whose counterpart has no colour out entirely', () => {
    // Absent from the map ⇒ the reducer takes the ordinary palette lookup, which is right for a
    // node that came from nowhere.
    expect(buildColorFades(new Map([['x', 'unknown']]), new Map(), colorOf)).toEqual([])
    expect(buildColorFades(new Map([['unknown', '__cluster__:1:0']]), new Map(), colorOf)).toEqual([])
  })

  it('skips a fade between two identical colours (nothing to animate)', () => {
    // A level-0 cluster that happens to share its parent colour: writing it every frame would be
    // pure churn against sigma's colour cache.
    expect(buildColorFades(new Map([['__cluster__:0:5', '__cluster__:1:1']]), new Map(), colorOf)).toEqual([])
  })

  it('fades several nodes independently from one shared progress value', () => {
    const fades = buildColorFades(
      new Map([['__cluster__:0:0', '__cluster__:1:0'], ['__cluster__:0:5', '__cluster__:1:0']]),
      new Map(),
      colorOf,
    )
    expect(fades.length).toBe(2)
    const colorById = new Map<string, string>()
    applyColorFrame(fades, colorById, 0)
    expect(colorById.get('__cluster__:0:0')).toBe(RED)
    expect(colorById.get('__cluster__:0:5')).toBe(RED)
    applyColorFrame(fades, colorById, 1)
    expect(colorById.get('__cluster__:0:0')).toBe(GREEN)
    expect(colorById.get('__cluster__:0:5')).toBe(BLUE)
  })

  it('re-derives from the endpoints every frame rather than accumulating', () => {
    const fades = buildColorFades(new Map([['__cluster__:0:0', '__cluster__:1:0']]), new Map(), colorOf)
    const colorById = new Map<string, string>()
    for (const mix of [0, 0.25, 0.5, 0.25, 0]) applyColorFrame(fades, colorById, mix)
    expect(colorById.get('__cluster__:0:0')).toBe(RED)          // exactly back to the start
  })

  it('handles the #rgb shorthand the reducer own fallback uses', () => {
    const fades = buildColorFades(new Map([['a', 'b']]), new Map(), id => (id === 'a' ? '#000' : '#999'))
    const colorById = new Map<string, string>()
    applyColorFrame(fades, colorById, 1)
    expect(colorById.get('a')).toBe('#000000')
  })

  it('emits a BOUNDED set of colour strings over a whole transition', () => {
    const fades = buildColorFades(new Map([['__cluster__:0:0', '__cluster__:1:0']]), new Map(), colorOf)
    const colorById = new Map<string, string>()
    const seen = new Set<string>()
    let mix = 0
    for (let frame = 0; frame < TRANSITION_MAX_FRAMES; frame++) {
      mix = stepEdgeMix(mix)
      applyColorFrame(fades, colorById, mix)
      seen.add(colorById.get('__cluster__:0:0')!)
    }
    expect(seen.size).toBeLessThanOrEqual(COLOR_MIX_STEPS + 1)
  })
})

describe('seedTargets', () => {
  it('plants every outgoing node on its own drawn position and size', () => {
    expect(seedTargets([out('a', 3, 4, 12)])).toEqual([{ key: 'a', x: 3, y: 4, radius: 12, count: 1 }])
  })

  it('seeding a cleared layer moves nothing (the ease is a no-op)', () => {
    const layer = new KeyedTweenLayer()
    layer.reconcile(seedTargets([out('a', 3, 4, 12)]), transitionOpts())
    const sprite = layer.live.find(s => s.key === 'a')!
    expect(sprite.x).toBeCloseTo(3, 10)
    expect(sprite.y).toBeCloseTo(4, 10)
    expect(sprite.radius).toBeCloseTo(12, 10)
  })

  it('births every entering node at RADIUS 0, so nothing is visible on the seed frame', () => {
    const layer = new KeyedTweenLayer()
    const sizeById = new Map<string, number>()
    applyTweenFrame(
      layer,
      seedTargets([out('a', 0, 0)], [{ id: 'born', x: 5, y: 5 }]),
      transitionOpts(),
      attrs([['a', 0, 0], ['born', 5, 5]]),
      sizeById,
      [],
    )
    // The vendored ENTER path births a sprite AT its target radius — the only way to grow one in is
    // to make that target 0 on the frame it is born.
    expect(sizeById.get('born')).toBe(0)
    expect(sizeById.get('born')!).toBeLessThanOrEqual(TRANSITION_HIDE_BELOW)

    // …and from the next frame it eases up toward its real size.
    applyTweenFrame(
      layer,
      [{ key: 'a', x: 0, y: 0, radius: 10, count: 1 }, { key: 'born', x: 5, y: 5, radius: 8, count: 1 }],
      transitionOpts(),
      attrs([['a', 0, 0], ['born', 5, 5]]),
      sizeById,
      [],
    )
    expect(sizeById.get('born')).toBeCloseTo(8 * TRANSITION_EASE, 10)
    expect(sizeById.get('born')!).toBeGreaterThan(TRANSITION_HIDE_BELOW)
  })
})

describe('fillTweenTargets', () => {
  // The dense-index seam: `ids` is lexically sorted, so slot i belongs to ids[i] and never to the
  // i-th node of the graph. Insertion order here is deliberately the reverse.
  const ids = ['a', 'b', 'c']
  const positions = Float32Array.of(1, 2, 3, 4, 5, 6)
  const nodesById = new Map([['c', node('c')], ['b', node('b')], ['a', node('a')]])

  it('reads each id out of its own dense slot', () => {
    const targets: TweenTarget[] = []
    const n = fillTweenTargets(targets, ids, positions, nodesById, () => 7)
    expect(n).toBe(3)
    expect(targets.map(t => [t.key, t.x, t.y])).toEqual([['a', 1, 2], ['b', 3, 4], ['c', 5, 6]])
    expect(targets.every(t => t.radius === 7)).toBe(true)
  })

  it('skips ids the incoming graph does not have, and compacts the result', () => {
    const targets: TweenTarget[] = []
    const partial = new Map([['a', node('a')], ['c', node('c')]])
    const n = fillTweenTargets(targets, ids, positions, partial, () => 1)
    expect(n).toBe(2)
    expect(targets.slice(0, n).map(t => [t.key, t.x])).toEqual([['a', 1], ['c', 5]])
  })

  it('recycles the target objects across frames (no per-frame allocation)', () => {
    const targets: TweenTarget[] = []
    fillTweenTargets(targets, ids, positions, nodesById, () => 1)
    const first = targets[0]
    fillTweenTargets(targets, ids, Float32Array.of(9, 9, 9, 9, 9, 9), nodesById, () => 2)
    expect(targets[0]).toBe(first)
    expect(first.x).toBe(9)
    expect(first.radius).toBe(2)
  })

  it('re-reads the size every frame, so a size that depends on the new graph is picked up', () => {
    const targets: TweenTarget[] = []
    let size = 4
    fillTweenTargets(targets, ids, positions, nodesById, () => size)
    size = 20
    fillTweenTargets(targets, ids, positions, nodesById, () => size)
    expect(targets[0].radius).toBe(20)
  })
})

describe('applyTweenFrame', () => {
  const opts = transitionOpts()

  it('does NOT touch a live node position — the kernel owns that', () => {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([['a', 0, 0]])
    const sizeById = new Map<string, number>()
    applyTweenFrame(layer, seedTargets([out('a', 0, 0)]), opts, positionsById, sizeById, [])
    // The frame loop has already written the kernel position for this node; the tween must leave it
    // exactly there rather than easing it and putting the lag back.
    positionsById.get('a')!.x = 42
    applyTweenFrame(layer, [{ key: 'a', x: 10, y: 0, radius: 10, count: 1 }], opts, positionsById, sizeById, [])
    expect(positionsById.get('a')!.x).toBe(42)
    expect(sizeById.get('a')).toBeCloseTo(10, 10)
  })

  it('DOES move a ghost, which is in no layout at all', () => {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([['a', 0, 0], ['ghost', 5, 0]])
    const sizeById = new Map<string, number>()
    applyTweenFrame(layer, seedTargets([out('a', 0, 0), out('ghost', 5, 0)]), opts, positionsById, sizeById, [])
    const result = applyTweenFrame(
      layer,
      [{ key: 'a', x: 0, y: 0, radius: 10, count: 1 }],
      transitionOpts(() => 'a'),
      positionsById, sizeById, ['ghost'],
    )
    expect(result.exitingRemaining).toBe(1)
    expect(positionsById.get('ghost')!.x).toBeCloseTo(5 + (0 - 5) * TRANSITION_EASE, 10)
    expect(sizeById.get('ghost')!).toBeLessThan(10)
    expect(sizeById.get('ghost')!).toBeGreaterThan(0)
  })

  it('sends a ghost to its NAMED successor even when a nearer live sprite exists', () => {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([['ghost', 0, 0], ['near', 1, 0], ['far', 100, 0]])
    const sizeById = new Map<string, number>()
    applyTweenFrame(
      layer, seedTargets([out('ghost', 0, 0), out('near', 1, 0), out('far', 100, 0)]),
      opts, positionsById, sizeById, [],
    )
    applyTweenFrame(
      layer,
      [{ key: 'near', x: 1, y: 0, radius: 10, count: 1 }, { key: 'far', x: 100, y: 0, radius: 10, count: 1 }],
      transitionOpts(() => 'far'),
      positionsById, sizeById, ['ghost'],
    )
    expect(positionsById.get('ghost')!.x).toBeCloseTo(100 * TRANSITION_EASE, 10)
  })

  it('fades a ghost in place when nothing succeeds it (the splitting parent)', () => {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([['parent', 0, 0], ['child', 50, 0]])
    const sizeById = new Map<string, number>()
    applyTweenFrame(layer, seedTargets([out('parent', 0, 0), out('child', 50, 0)]), opts, positionsById, sizeById, [])
    applyTweenFrame(
      layer,
      [{ key: 'child', x: 50, y: 0, radius: 10, count: 1 }],
      transitionOpts(() => null),
      positionsById, sizeById, ['parent'],
    )
    expect(positionsById.get('parent')!.x).toBe(0)          // no travel at all
    expect(sizeById.get('parent')!).toBeLessThan(10)        // still shrinking away
  })

  it('leaves a dropped ghost at a size the reducer HIDES, not at sigma 2px default', () => {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([['a', 0, 0], ['ghost', 5, 0]])
    const sizeById = new Map<string, number>()
    applyTweenFrame(layer, seedTargets([out('a', 0, 0), out('ghost', 5, 0)]), opts, positionsById, sizeById, [])
    let result = { exitingRemaining: 1, maxSizeDelta: 0 }
    for (let i = 0; i < 60 && result.exitingRemaining > 0; i++) {
      result = applyTweenFrame(
        layer, [{ key: 'a', x: 0, y: 0, radius: 10, count: 1 }], opts, positionsById, sizeById, ['ghost'],
      )
    }
    expect(result.exitingRemaining).toBe(0)
    expect(sizeById.get('ghost')).toBe(0)
    // …and it stays 0 on every later frame, not just the one it died on. Size 0 is NOT enough on
    // its own: sigma rewrites a falsy size to 2 (applyNodeDefaults), which is why the reducer turns
    // anything in this band into `hidden`.
    applyTweenFrame(layer, [{ key: 'a', x: 0, y: 0, radius: 10, count: 1 }], opts, positionsById, sizeById, ['ghost'])
    expect(sizeById.get('ghost')).toBe(0)
    expect(sizeById.get('ghost')!).toBeLessThanOrEqual(TRANSITION_HIDE_BELOW)
  })

  it('reports the largest SIZE lag, which is what the end test waits on', () => {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([['a', 0, 0]])
    const sizeById = new Map<string, number>()
    applyTweenFrame(layer, seedTargets([], [{ id: 'a', x: 0, y: 0 }]), opts, positionsById, sizeById, [])
    const target = [{ key: 'a', x: 0, y: 0, radius: 10, count: 1 }]
    const first = applyTweenFrame(layer, target, opts, positionsById, sizeById, [])
    // Grown 18% of the way, so 82% of the radius is still to come.
    expect(first.maxSizeDelta).toBeCloseTo(10 * (1 - TRANSITION_EASE), 4)
    let last = first
    for (let i = 0; i < 60; i++) last = applyTweenFrame(layer, target, opts, positionsById, sizeById, [])
    expect(last.maxSizeDelta).toBeLessThan(TRANSITION_SIZE_EPSILON)
  })
})

describe('isTransitionDone', () => {
  it('needs BOTH no ghosts left and every size landed', () => {
    expect(isTransitionDone({ exitingRemaining: 1, maxSizeDelta: 0 }, 5)).toBe(false)
    expect(isTransitionDone({ exitingRemaining: 0, maxSizeDelta: 5 }, 5)).toBe(false)
    expect(isTransitionDone({ exitingRemaining: 0, maxSizeDelta: TRANSITION_SIZE_EPSILON }, 5)).toBe(true)
  })

  it('gives up at the frame cap so a never-dying ghost cannot hold the union graph forever', () => {
    expect(isTransitionDone({ exitingRemaining: 3, maxSizeDelta: 999 }, TRANSITION_MAX_FRAMES)).toBe(true)
  })
})

describe('a drill, end to end', () => {
  // Two cluster nodes at (-40, 0) and (40, 0) are replaced by six leaf nodes spread across a
  // 180-unit span — the shape of the fixture's level-0 -> leaf drill. The leaves are already at
  // their kernel positions on frame 1: the kernel was warm-seeded, so the transition is not
  // carrying them anywhere.
  const clusters = [out('__cluster__:0:0', -40, 0, 20), out('__cluster__:0:1', 40, 0, 20)]
  const leafIds = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5']
  const leafX = [-90, -60, -30, 30, 60, 90]
  // The hierarchy's answer, not the geometry's: the LEFT cluster's members are the left-hand
  // leaves, so it merges into L0 at -90 — which is the FURTHEST of the six, not the nearest.
  const successors: Record<string, string> = { '__cluster__:0:0': 'L0', '__cluster__:0:1': 'L5' }
  const opts = transitionOpts(key => successors[key] ?? null)

  function run() {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([
      ['__cluster__:0:0', -40, 0],
      ['__cluster__:0:1', 40, 0],
      ...leafIds.map((id, i): [string, number, number] => [id, leafX[i], 0]),
    ])
    const sizeById = new Map<string, number>()
    const exitingIds = clusters.map(c => c.node.id)
    // The clusters are drawn; the leaves are newborn (kernel-seeded on their parent, radius 0).
    const entering = leafIds.map((id, i) => ({ id, x: leafX[i], y: 0 }))
    applyTweenFrame(layer, seedTargets(clusters, entering), opts, positionsById, sizeById, [])
    const targets: TweenTarget[] = leafIds.map((id, i) => ({ key: id, x: leafX[i], y: 0, radius: 8, count: 1 }))
    return { layer, positionsById, sizeById, exitingIds, targets }
  }

  it('grows every child in from nothing without moving it', () => {
    const { layer, positionsById, sizeById, exitingIds, targets } = run()
    expect(sizeById.get('L0')).toBe(0)
    applyTweenFrame(layer, targets, opts, positionsById, sizeById, exitingIds)
    expect(sizeById.get('L0')).toBeCloseTo(8 * TRANSITION_EASE, 10)
    // …and the leaf is exactly where the kernel put it, because the tween never wrote it.
    expect(positionsById.get('L0')!.x).toBe(-90)
  })

  it('slides each cluster into the successor it NAMES, then ends', () => {
    const { layer, positionsById, sizeById, exitingIds, targets } = run()
    let result = applyTweenFrame(layer, targets, opts, positionsById, sizeById, exitingIds)
    // Spatially the left cluster's nearest live neighbour is L2 at -30 (10 away); its true
    // successor is L0 at -90 (50 away), and that is where it goes.
    expect(positionsById.get('__cluster__:0:0')!.x).toBeCloseTo(-40 + (-90 - -40) * TRANSITION_EASE, 6)
    expect(sizeById.get('__cluster__:0:0')!).toBeLessThan(20)

    let frames = 1
    while (!isTransitionDone(result, frames) && frames < TRANSITION_MAX_FRAMES) {
      result = applyTweenFrame(layer, targets, opts, positionsById, sizeById, exitingIds)
      frames += 1
    }
    // Ended on its own terms, not on the safety cap — and quickly: the transition now lasts a ghost
    // lifetime, not a whole layout settle.
    expect(frames).toBeLessThan(TRANSITION_MAX_FRAMES)
    expect(frames).toBeLessThan(40)
    expect(result.exitingRemaining).toBe(0)
    for (const id of exitingIds) expect(sizeById.get(id)).toBe(0)
    // Every leaf has grown to within the size epsilon of full — which is what the end test waits
    // for — and has never moved.
    leafIds.forEach((id, i) => {
      expect(8 - sizeById.get(id)!).toBeLessThanOrEqual(TRANSITION_SIZE_EPSILON)
      expect(positionsById.get(id)!.x).toBe(leafX[i])
    })
  })

  it('survives an interruption: re-seeding from mid-flight state keeps the picture continuous', () => {
    const { layer, positionsById, sizeById, exitingIds, targets } = run()
    for (let i = 0; i < 4; i++) applyTweenFrame(layer, targets, opts, positionsById, sizeById, exitingIds)
    const midL0Size = sizeById.get('L0')!
    const midGhost = positionsById.get('__cluster__:0:0')!.x
    const midGhostSize = sizeById.get('__cluster__:0:0')!
    expect(midGhostSize).toBeGreaterThan(0)

    // A second drill: rebuild the outgoing set from what is on screen RIGHT NOW (the component does
    // exactly this, ghosts at size 0 excluded), clear, re-seed, continue.
    const drawn: OutgoingNode[] = []
    for (const [id, pos] of positionsById) {
      const size = sizeById.get(id)
      if (size === 0) continue
      drawn.push({ node: node(id), x: pos.x, y: pos.y, size: size ?? 8 })
    }
    layer.clear()
    applyTweenFrame(layer, seedTargets(drawn), opts, positionsById, sizeById, [])
    // The seed frame moved nothing and resized nothing: the picture is exactly where the
    // interruption found it, half-grown leaves and half-faded ghost alike.
    expect(positionsById.get('__cluster__:0:0')!.x).toBeCloseTo(midGhost, 6)
    expect(sizeById.get('__cluster__:0:0')).toBeCloseTo(midGhostSize, 6)
    expect(sizeById.get('L0')).toBeCloseTo(midL0Size, 6)

    // And the ghost is still a live sprite, so it can go on travelling out under the new targets.
    const after = applyTweenFrame(layer, targets, opts, positionsById, sizeById, exitingIds)
    expect(after.exitingRemaining).toBe(2)
  })
})
