import { describe, it, expect } from 'vitest'
import { createStyleResolver, effectiveNodeSize, type ResolvedNodeDisplay } from './styleResolver.ts'
import { isExpanderNode } from '../graph/clusters.ts'
import { TRANSITION_HIDE_BELOW } from '../lib/drillTransition.ts'
import type { GraphNode } from '../types/graph.ts'

// The RESOLVER'S DOMAIN IS "one reference implementation": createStyleResolver deps live read the
// same channel maps the old inline nodeReducer read (GraphView.tsx:1512-1546). To PROVE the
// extraction is behavior-identical we keep a copy of the ORIGINAL reducer body here as the
// reference and assert the resolver matches it across many fixtures/states.

const UNKNOWN_NODE_COLOR = '#999'
const EXPANDER_NODE_COLOR = '#f59e0b'

function nodeDisplayColorRef(node: GraphNode, getNodeColor: (n: GraphNode) => string): string {
  return isExpanderNode(node) ? EXPANDER_NODE_COLOR : getNodeColor(node)
}

function effectiveNodeSizeRef(
  id: string,
  graphNode: GraphNode | undefined,
  transition: TransitionLike | null,
  band: BandLike | null,
  getNodeSize: (n: GraphNode) => number,
): number {
  const tweenSize = transition ? transition.sizeById.get(id) : undefined
  return tweenSize ?? band?.channels.sizeById.get(id) ?? (graphNode ? getNodeSize(graphNode) : 1)
}

/** The original inline nodeReducer (GraphView.tsx:1512-1546), preserved verbatim as the
 *  oracle. */
function referenceReducer(
  node: string,
  data: { x: number; y: number; nodeType: string },
  latest: LatestLike,
  transition: TransitionLike | null,
  band: BandLike | null,
  labelIds: Set<string>,
  unionNodesBy: (id: string) => GraphNode | undefined,
): ResolvedNodeDisplay {
  const graphNode = transition ? unionNodesBy(node) : latest.nodesById.get(node)
  const displayName = graphNode ? latest.getNodeDisplayName(graphNode) : ''
  const size = effectiveNodeSizeRef(node, graphNode, transition, band, latest.getNodeSize)
  const hidden = size <= TRANSITION_HIDE_BELOW
  const labelled = Boolean(graphNode) && !hidden && (
    (graphNode !== undefined && isExpanderNode(graphNode))
    || latest.newlyExpandedNodeIds.has(node)
    || latest.focusedNodeId === node
    || labelIds.has(node)
  )
  return {
    x: data.x,
    y: data.y,
    nodeType: data.nodeType,
    size,
    color: transition?.colorById.get(node)
      ?? band?.channels.colorById.get(node)
      ?? (graphNode ? nodeDisplayColorRef(graphNode, latest.getNodeColor) : UNKNOWN_NODE_COLOR),
    label: labelled ? displayName : '',
    hoverLabel: displayName,
    isNewlyExpanded: latest.newlyExpandedNodeIds.has(node),
    hidden,
    forceLabel: labelled,
  }
}

// --- Fixture helpers ---------------------------------------------------------------

function node(id: string, opts: { name?: string; expander?: boolean } = {}): GraphNode {
  return { id, name: opts.name ?? id, label: opts.name ?? id, expansionKind: opts.expander ? 'node' : undefined }
}

interface LatestLike {
  nodesById: Map<string, GraphNode>
  getNodeDisplayName: (n: GraphNode) => string
  getNodeSize: (n: GraphNode) => number
  getNodeColor: (n: GraphNode) => string
  newlyExpandedNodeIds: Set<string>
  focusedNodeId: string | null
}
interface TransitionLike { nodesById: Map<string, GraphNode>; sizeById: Map<string, number>; colorById: Map<string, string> }
interface BandLike { channels: { sizeById: Map<string, number>; colorById: Map<string, string> } }

/** Build a resolver AND the reference oracle over the same live state, returning a function that
 *  checks `id` under `data`. */
function harness(latest: LatestLike, transition: TransitionLike | null, band: BandLike | null, labelIds: Set<string>) {
  const resolver = createStyleResolver({
    lookupNode: id => (transition ? transition.nodesById.get(id) : latest.nodesById.get(id)),
    getNodeDisplayName: n => latest.getNodeDisplayName(n),
    getNodeSize: n => latest.getNodeSize(n),
    getNodeColor: n => latest.getNodeColor(n),
    colorOf: id => transition?.colorById.get(id) ?? band?.channels.colorById.get(id),
    sizeOf: id => transition?.sizeById.get(id) ?? band?.channels.sizeById.get(id),
    hasForcedLabel: id => labelIds.has(id),
    isNewlyExpanded: id => latest.newlyExpandedNodeIds.has(id),
    getFocusedNodeId: () => latest.focusedNodeId ?? null,
  })
  return (id: string, data: { x: number; y: number; nodeType: string }) => {
    const expected = referenceReducer(id, data, latest, transition, band, labelIds, id => transition!.nodesById.get(id))
    const actual = resolver.resolve({ id, x: data.x, y: data.y, nodeType: data.nodeType })
    expect(actual).toEqual(expected)
    return actual
  }
}

const nodes = new Map<string, GraphNode>([
  ['n1', node('n1', { name: 'Alpha' })],
  ['n2', node('n2', { name: 'Beta' })],
  ['n3', node('n3', { name: 'Gamma' })],
  ['exp', node('exp', { name: 'Expander', expander: true })],
])

function baseLatest(): LatestLike {
  return {
    nodesById: nodes,
    getNodeDisplayName: n => n.name,
    getNodeSize: n => (n.id === 'n3' ? 30 : 10),
    getNodeColor: n => ({ n1: '#111111', n2: '#222222', n3: '#333333', exp: '#444444' })[n.id] ?? '#999999',
    newlyExpandedNodeIds: new Set<string>(),
    focusedNodeId: null,
  }
}

describe('StyleResolver', () => {
  it('matches the original nodeReducer on the plateau (no transition/band)', () => {
    const latest = baseLatest()
    const check = harness(latest, null, null, new Set())
    check('n1', { x: 1, y: 2, nodeType: 'leaf' })
    check('n2', { x: 3, y: 4, nodeType: 'leaf' })
    check('n3', { x: 5, y: 6, nodeType: 'cluster' })
  })

  it('colors an expander node with the expander colour, not its palette colour', () => {
    const latest = baseLatest()
    const actual = harness(latest, null, null, new Set())('exp', { x: 0, y: 0, nodeType: 'x' })
    expect(actual.color).toBe(EXPANDER_NODE_COLOR)
  })

  it('returns the unknown-node fallback for an id with no graph node (a pure ghost)', () => {
    const latest = baseLatest()
    const actual = harness(latest, null, null, new Set())('ghost', { x: 9, y: 9, nodeType: 'leaf' })
    expect(actual.color).toBe(UNKNOWN_NODE_COLOR)
    expect(actual.label).toBe('')
    expect(actual.hoverLabel).toBe('')
  })

  it('applies the transition size channel and the size-hidden threshold (TRANSITION_HIDE_BELOW)', () => {
    const latest = baseLatest()
    const transition: TransitionLike = {
      nodesById: nodes,
      sizeById: new Map([['n1', TRANSITION_HIDE_BELOW - 0.01], ['n2', 20]]),
      colorById: new Map(),
    }
    const hidden = harness(latest, transition, null, new Set())('n1', { x: 0, y: 0, nodeType: 'leaf' })
    expect(hidden.hidden).toBe(true)
    expect(hidden.size).toBe(TRANSITION_HIDE_BELOW - 0.01)
    const grown = harness(latest, transition, null, new Set())('n2', { x: 0, y: 0, nodeType: 'leaf' })
    expect(grown.size).toBe(20)
    expect(grown.hidden).toBe(false)
  })

  it('prefers the transition colour channel over the plateau lookup', () => {
    const latest = baseLatest()
    const transition: TransitionLike = { nodesById: nodes, sizeById: new Map(), colorById: new Map([['n1', '#ff0000']]) }
    const r = harness(latest, transition, null, new Set())('n1', { x: 0, y: 0, nodeType: 'leaf' })
    expect(r.color).toBe('#ff0000')
  })

  it('falls back to the band colour/size channels then the plateau', () => {
    const latest = baseLatest()
    const band: BandLike = { channels: { sizeById: new Map([['n1', 7]]), colorById: new Map([['n2', '#00ff00']]) } }
    const bySize = harness(latest, null, band, new Set())('n1', { x: 1, y: 1, nodeType: 'leaf' })
    expect(bySize.size).toBe(7)
    const byColor = harness(latest, null, band, new Set())('n2', { x: 1, y: 1, nodeType: 'leaf' })
    expect(byColor.color).toBe('#00ff00')
    // n3 not in either channel -> plateau
    const plateau = harness(latest, null, band, new Set())('n3', { x: 1, y: 1, nodeType: 'leaf' })
    expect(plateau.size).toBe(30)
    expect(plateau.color).toBe('#333333')
  })

  it('forces labels via hasForcedLabel, and honours isNewlyExpanded / focusedNodeId', () => {
    const latest = baseLatest()
    latest.newlyExpandedNodeIds.add('n2')
    latest.focusedNodeId = 'n1'
    const check = harness(latest, null, null, new Set(['n3']))
    expect(check('n1', { x: 0, y: 0, nodeType: 'leaf' }).label).toBe('Alpha') // focused
    expect(check('n2', { x: 0, y: 0, nodeType: 'leaf' }).label).toBe('Beta') // newly expanded
    expect(check('n3', { x: 0, y: 0, nodeType: 'leaf' }).label).toBe('Gamma') // forced
    expect(check('n1', { x: 0, y: 0, nodeType: 'leaf' }).isNewlyExpanded).toBe(false)
    expect(check('n2', { x: 0, y: 0, nodeType: 'leaf' }).isNewlyExpanded).toBe(true)
    expect(check('n1', { x: 0, y: 0, nodeType: 'leaf' }).forceLabel).toBe(true)
  })

  it('resolveInto writes into the caller-provided record (zero-alloc contract) and equals resolve()', () => {
    const latest = baseLatest()
    const resolver = createStyleResolver({
      lookupNode: id => latest.nodesById.get(id),
      getNodeDisplayName: n => n.name,
      getNodeSize: n => latest.getNodeSize(n),
      getNodeColor: n => latest.getNodeColor(n),
      colorOf: () => undefined,
      sizeOf: () => undefined,
      hasForcedLabel: () => false,
      isNewlyExpanded: () => false,
      getFocusedNodeId: () => null,
    })
    const out = {} as ResolvedNodeDisplay
    const returned = resolver.resolveInto({ id: 'n1', x: 5, y: 6, nodeType: 'leaf' }, out)
    expect(returned).toBe(out)
    expect(out).toEqual(resolver.resolve({ id: 'n1', x: 5, y: 6, nodeType: 'leaf' }))
  })

  it('transitions with a union node set resolve through the union lookup (ghost + survivor)', () => {
    const latest = baseLatest()
    // A union graph that has an EXTRA survivor not in the latest (the entering picture).
    const unionNodes = new Map<string, GraphNode>(nodes)
    unionNodes.set('new born', node('new born', { name: 'Newborn' }))
    const transition: TransitionLike = { nodesById: unionNodes, sizeById: new Map([['new born', 4]]), colorById: new Map([['new born', '#abc123']]) }
    const r = harness(latest, transition, null, new Set(['new born']))('new born', { x: 1, y: 2, nodeType: 'leaf' })
    expect(r.label).toBe('Newborn') // forced label via the union's display name
    expect(r.size).toBe(4)
    expect(r.color).toBe('#abc123')
  })
})

describe('the static per-node memo (the hot-path diet, T4)', () => {
  function memoHarness() {
    const latest = baseLatest()
    let nameCalls = 0
    let colorCalls = 0
    const live = new Map(nodes)
    const resolver = createStyleResolver({
      lookupNode: id => live.get(id),
      getNodeDisplayName: n => { nameCalls += 1; return latest.getNodeDisplayName(n) },
      getNodeSize: n => latest.getNodeSize(n),
      getNodeColor: n => { colorCalls += 1; return latest.getNodeColor(n) },
      colorOf: () => undefined,
      sizeOf: () => undefined,
      hasForcedLabel: () => false,
      isNewlyExpanded: () => false,
      getFocusedNodeId: () => null,
    })
    const out = {} as ResolvedNodeDisplay
    const run = () => resolver.resolveInto({ id: 'n1', x: 0, y: 0, nodeType: 'leaf' }, out)
    return { resolver, run, live, counts: () => ({ nameCalls, colorCalls }) }
  }

  it('resolves the display name and base colour ONCE across many frames', () => {
    const h = memoHarness()
    const first = { ...h.run() }
    for (let frame = 0; frame < 20; frame++) h.run()
    expect(h.counts()).toEqual({ nameCalls: 1, colorCalls: 1 })
    // ...and every frame still answers exactly what the first one did.
    expect({ ...h.run() }).toEqual(first)
  })

  it('a replaced GraphNode object invalidates the memo by itself — no epoch, nothing to keep in sync', () => {
    const h = memoHarness()
    h.run()
    h.live.set('n1', node('n1', { name: 'Renamed' }))
    expect(h.run().hoverLabel).toBe('Renamed')
    expect(h.counts().nameCalls).toBe(2)
  })

  it('resetStatics() covers the case identity cannot see: the styling functions changing their minds', () => {
    const h = memoHarness()
    h.run()
    expect(h.counts().nameCalls).toBe(1)
    h.resolver.resetStatics()
    h.run()
    expect(h.counts().nameCalls).toBe(2)
  })

  it('an unknown node still falls back without poisoning the memo', () => {
    const h = memoHarness()
    const out = {} as ResolvedNodeDisplay
    const r = h.resolver.resolveInto({ id: 'nope', x: 0, y: 0, nodeType: 'leaf' }, out)
    expect(r.color).toBe(UNKNOWN_NODE_COLOR)
    expect(r.hoverLabel).toBe('')
    expect(h.counts()).toEqual({ nameCalls: 0, colorCalls: 0 })
  })
})

describe('effectiveNodeSize export', () => {
  it('resolves tween -> band -> plateau -> fallback with the same precedence as the fork', () => {
    const n = node('n1', { name: 'x' })
    expect(effectiveNodeSize('n1', n, () => undefined, () => 10)).toBe(10)
    expect(effectiveNodeSize('n1', undefined, () => undefined, () => 10)).toBe(1) // no graphNode -> 1
    expect(effectiveNodeSize('n1', n, () => 7, () => 10)).toBe(7)
    expect(effectiveNodeSize('n1', undefined, () => 7, () => 10)).toBe(7) // channel beats fallback
  })
})
