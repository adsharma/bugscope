// The three owned 2D passes, driven against a recording context (canvas2dTestStub) and hand-
// computed projections. Each block cites the fork loop it ports (sigma.ts = the fork's sigma.ts).
//
// THE FRAME IS CHOSEN SO THE PROJECTION IS EXACT INTEGER ARITHMETIC. With bbox [-270,270]² the
// normalisation span is 540, which is also `min(width,height) - 2*padding` for an 800x600 stage
// at padding 30 — so the affine collapses to k = 1 and the map is literally
//   viewportX = worldX + 400,  viewportY = 300 - worldY
// at camera home. That matters for the margin-cull boundary tests, which have to land a label at
// EXACTLY width + X_LABEL_MARGIN with no float slack to argue about.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { describe, it, expect } from 'vitest'
import { NodeDisplayCache } from './displayPipeline.ts'
import { createRecordingCtx2d } from './canvas2dTestStub.ts'
import {
  renderEdgeLabelPass,
  renderHoverPass,
  renderLabelPass,
  type OverlayEdgeSource,
} from './overlay.ts'
import { X_LABEL_MARGIN, Y_LABEL_MARGIN } from './settings.ts'
import { scaleSize, worldToViewport, type ViewFrame } from './viewTransform.ts'
import type { EdgeLabelData, EdgeLabelNodeData, LabelData } from '../graph/draw.ts'

const WIDTH = 800
const HEIGHT = 600

function frameAt(ratio = 1, angle = 0): ViewFrame {
  return {
    bbox: { x: [-270, 270], y: [-270, 270] },
    camera: { x: 0.5, y: 0.5, ratio, angle },
    dimensions: { width: WIDTH, height: HEIGHT },
    padding: 30,
  }
}

/** The frame above, by hand: k = 1, tx = 400, ty = 300, ySign = -1. */
function project(worldX: number, worldY: number) {
  return { x: worldX + 400, y: 300 - worldY }
}

interface NodeSpec {
  x: number
  y: number
  size?: number
  label?: string
  hoverLabel?: string
  color?: string
  hidden?: boolean
  forceLabel?: boolean
  newlyExpanded?: boolean
}

/** Build a filled display cache. `extra` grows the cache BEYOND the live nodes so the stale-tail
 *  hazard (grow-only arrays holding a dead graph's entries) is reproducible. */
function cacheOf(nodes: NodeSpec[], extra: NodeSpec[] = []) {
  const cache = new NodeDisplayCache()
  const all = [...nodes, ...extra]
  cache.ensure(all.length)
  all.forEach((n, i) => {
    cache.positions[2 * i] = n.x
    cache.positions[2 * i + 1] = n.y
    cache.sizes[i] = n.size ?? 10
    cache.colorStrings[i] = n.color ?? '#123456'
    cache.labels[i] = n.label ?? ''
    cache.hoverLabels[i] = n.hoverLabel ?? (n.label ?? '')
    cache.nodeTypes[i] = 'leaf'
    cache.hiddenFlags[i] = n.hidden ? 1 : 0
    cache.forceLabels[i] = (n.forceLabel ?? Boolean(n.label)) ? 1 : 0
    cache.newlyExpanded[i] = n.newlyExpanded ? 1 : 0
  })
  return { cache, nodeCount: nodes.length }
}

/** A painter spy. The passes reuse ONE scratch record per pass, so every capture must COPY. */
function labelSpy() {
  const seen: LabelData[] = []
  return {
    seen,
    draw: (_ctx: CanvasRenderingContext2D, data: LabelData) => { seen.push({ ...data }) },
    labels: () => seen.map(d => d.label),
  }
}

function edgeSpy() {
  const seen: Array<{ edge: EdgeLabelData; source: EdgeLabelNodeData; target: EdgeLabelNodeData }> = []
  return {
    seen,
    draw: (
      _ctx: CanvasRenderingContext2D,
      edge: EdgeLabelData,
      source: EdgeLabelNodeData,
      target: EdgeLabelNodeData,
    ) => { seen.push({ edge: { ...edge }, source: { ...source }, target: { ...target } }) },
    keys: () => seen.map(s => s.edge.key),
  }
}

/** A CSR edge source in the shape GraphStore.forEachCsrEdge produces. */
function edgeSource(
  edges: Array<{ source: number; target: number; key: string; attributes: Record<string, unknown> }>,
): OverlayEdgeSource {
  return {
    forEachCsrEdge(callback) {
      edges.forEach((e, i) => callback(i, e.source, e.target, e.key, e.attributes))
    },
  }
}

/** The same source WITH the four random-access reads GraphStore provides — what a candidate-driven
 *  pass needs. (Without them the pass falls back to the full scan; that fallback is asserted too.) */
function randomAccessEdgeSource(
  edges: Array<{ source: number; target: number; key: string; attributes: Record<string, unknown> }>,
): OverlayEdgeSource {
  return {
    ...edgeSource(edges),
    edgeSourceIndexAt: position => edges[position].source,
    edgeTargetIndexAt: position => edges[position].target,
    edgeKeyAt: position => edges[position].key,
    edgeAttributesAt: position => edges[position].attributes,
  }
}

// ---------------------------------------------------------------------------------------------
// renderLabelPass — :fp sigma.ts:1007-1082
// ---------------------------------------------------------------------------------------------

describe('renderLabelPass', () => {
  it('clears the whole overlay canvas in CSS px BEFORE painting anything (clear ownership)', () => {
    const view = createRecordingCtx2d({ width: WIDTH, height: HEIGHT, pixelRatio: 2 })
    const { cache, nodeCount } = cacheOf([{ x: 0, y: 0, label: 'a' }])
    const spy = labelSpy()

    renderLabelPass(view.ctx, { frame: frameAt(), cache, nodeCount, draw: spy.draw })

    expect(view.calls[0].name).toBe('clearRect')
    // CSS px, not the 2x backing store: the context carries a scale(dpr, dpr).
    expect(view.calls[0].args).toEqual([0, 0, WIDTH, HEIGHT])
    expect(spy.labels()).toEqual(['a'])
  })

  it('clears even when the frame is unprojectable, then paints nothing (rotated camera)', () => {
    const view = createRecordingCtx2d({ width: WIDTH, height: HEIGHT })
    const { cache, nodeCount } = cacheOf([{ x: 0, y: 0, label: 'a' }])
    const spy = labelSpy()

    const drawn = renderLabelPass(view.ctx, { frame: frameAt(1, 0.3), cache, nodeCount, draw: spy.draw })

    expect(drawn).toBe(0)
    expect(view.callsNamed('clearRect')).toHaveLength(1)
    expect(spy.seen).toHaveLength(0)
  })

  it('paints only nodes the resolver labelled, and never a hidden one (:fp sigma.ts:1031)', () => {
    const view = createRecordingCtx2d()
    const { cache, nodeCount } = cacheOf([
      { x: 0, y: 0, label: 'shown' },
      { x: 10, y: 10 }, // resolver left the label empty -> not a candidate
      { x: 20, y: 20, label: 'hiddenNode', hidden: true },
      { x: 30, y: 30, label: 'alsoShown' },
    ])
    const spy = labelSpy()

    renderLabelPass(view.ctx, { frame: frameAt(), cache, nodeCount, draw: spy.draw })

    expect(spy.labels()).toEqual(['shown', 'alsoShown'])
  })

  it('projects exactly like the fork worldToViewport, and hands over the SCALED size', () => {
    const view = createRecordingCtx2d()
    const { cache, nodeCount } = cacheOf([{ x: 55, y: -30, size: 12, label: 'n', color: '#abcdef' }])
    const spy = labelSpy()
    const frame = frameAt(4) // scaleSize divides by sqrt(4) = 2

    renderLabelPass(view.ctx, { frame, cache, nodeCount, draw: spy.draw })

    const oracle = worldToViewport({ x: 55, y: -30 }, frame)
    expect(spy.seen[0].x).toBeCloseTo(oracle.x, 3)
    expect(spy.seen[0].y).toBeCloseTo(oracle.y, 3)
    expect(spy.seen[0].size).toBe(scaleSize(12, 4))
    expect(spy.seen[0].size).toBe(6)
    expect(spy.seen[0].color).toBe('#abcdef')
  })

  it('culls on X at exactly ±X_LABEL_MARGIN — the boundary itself SURVIVES (:fp sigma.ts:1048-1054)', () => {
    // x = worldX + 400. Right boundary: width + margin = 950 -> worldX 550. Left: -150 -> -550.
    const right = WIDTH + X_LABEL_MARGIN - 400
    const left = -X_LABEL_MARGIN - 400
    const { cache, nodeCount } = cacheOf([
      { x: right, y: 0, label: 'rightEdge' },
      { x: right + 0.5, y: 0, label: 'rightOut' },
      { x: left, y: 0, label: 'leftEdge' },
      { x: left - 0.5, y: 0, label: 'leftOut' },
    ])
    const spy = labelSpy()

    renderLabelPass(createRecordingCtx2d().ctx, { frame: frameAt(), cache, nodeCount, draw: spy.draw })

    expect(project(right, 0).x).toBe(WIDTH + X_LABEL_MARGIN)
    expect(spy.labels()).toEqual(['rightEdge', 'leftEdge'])
  })

  it('culls on Y at exactly ±Y_LABEL_MARGIN — the boundary itself SURVIVES', () => {
    // y = 300 - worldY. Bottom boundary: height + margin = 650 -> worldY -350. Top: -50 -> 350.
    const bottom = 300 - (HEIGHT + Y_LABEL_MARGIN)
    const top = 300 + Y_LABEL_MARGIN
    const { cache, nodeCount } = cacheOf([
      { x: 0, y: bottom, label: 'bottomEdge' },
      { x: 0, y: bottom - 0.5, label: 'bottomOut' },
      { x: 0, y: top, label: 'topEdge' },
      { x: 0, y: top + 0.5, label: 'topOut' },
    ])
    const spy = labelSpy()

    renderLabelPass(createRecordingCtx2d().ctx, { frame: frameAt(), cache, nodeCount, draw: spy.draw })

    expect(project(0, bottom).y).toBe(HEIGHT + Y_LABEL_MARGIN)
    expect(project(0, top).y).toBe(-Y_LABEL_MARGIN)
    expect(spy.labels()).toEqual(['bottomEdge', 'topEdge'])
  })

  it('never reads the display cache beyond nodeCount (the grow-only stale tail)', () => {
    const { cache, nodeCount } = cacheOf(
      [{ x: 0, y: 0, label: 'live' }],
      [{ x: 5, y: 5, label: 'ghostOfADeadGraph' }, { x: 6, y: 6, label: 'anotherGhost' }],
    )
    const spy = labelSpy()

    expect(cache.count).toBe(3)
    expect(nodeCount).toBe(1)
    renderLabelPass(createRecordingCtx2d().ctx, { frame: frameAt(), cache, nodeCount, draw: spy.draw })

    expect(spy.labels()).toEqual(['live'])
  })

  it('passes isNewlyExpanded and hoverLabel through (the amber-label channel)', () => {
    const { cache, nodeCount } = cacheOf([
      { x: 0, y: 0, label: 'fresh', hoverLabel: 'Fresh Node', newlyExpanded: true },
    ])
    const spy = labelSpy()

    renderLabelPass(createRecordingCtx2d().ctx, { frame: frameAt(), cache, nodeCount, draw: spy.draw })

    expect(spy.seen[0].isNewlyExpanded).toBe(true)
    expect(spy.seen[0].hoverLabel).toBe('Fresh Node')
  })

  it('drives the real painter end to end (the recording context sees a box and the text)', async () => {
    const { drawLabel } = await import('../graph/draw.ts')
    const view = createRecordingCtx2d()
    const { cache, nodeCount } = cacheOf([{ x: 0, y: 0, size: 10, label: 'hello' }])

    renderLabelPass(view.ctx, {
      frame: frameAt(),
      cache,
      nodeCount,
      draw: (ctx, data) => drawLabel(ctx, data, '#111', '#fff', false),
    })

    expect(view.texts()).toEqual(['hello'])
    // The box is drawn to the RIGHT of the node: preferredX = x + size + 5 - paddingX.
    expect(view.callsNamed('moveTo')[0].args[0]).toBeGreaterThan(project(0, 0).x)
  })

  // --- the candidate path (the one-loop frame assembly's output) -----------------------------
  it('DIFFERENTIAL: a candidate list paints exactly what the full node scan paints, in order', () => {
    const nodes: NodeSpec[] = [
      { x: -30, y: 0, label: '' },
      { x: 0, y: 0, label: 'one' },
      { x: 30, y: 0, label: '', hidden: true },
      { x: 60, y: 0, label: 'two' },
    ]
    const scan = labelSpy()
    const scanned = cacheOf(nodes)
    renderLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(), cache: scanned.cache, nodeCount: scanned.nodeCount, draw: scan.draw,
    })
    const candidate = labelSpy()
    renderLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(),
      cache: scanned.cache,
      nodeCount: scanned.nodeCount,
      draw: candidate.draw,
      candidates: new Int32Array([1, 3]),
      candidateCount: 2,
    })
    expect(candidate.labels()).toEqual(scan.labels())
    expect(candidate.seen).toEqual(scan.seen)
  })

  it('a candidate past nodeCount is dropped — the stale-tail rule survives the shortcut', () => {
    const { cache, nodeCount } = cacheOf(
      [{ x: 0, y: 0, label: 'live' }],
      [{ x: 5, y: 5, label: 'ghostOfADeadGraph' }],
    )
    const spy = labelSpy()
    renderLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(),
      cache,
      nodeCount,
      draw: spy.draw,
      candidates: new Int32Array([0, 1]),
      candidateCount: 2,
    })
    expect(spy.labels()).toEqual(['live'])
  })

  it('honours candidateCount, not the array length (the list is grow-only)', () => {
    const { cache, nodeCount } = cacheOf([{ x: 0, y: 0, label: 'one' }, { x: 20, y: 0, label: 'two' }])
    const spy = labelSpy()
    const candidates = new Int32Array([0, 1, 0, 0]) // a grown list with a live prefix of 1
    renderLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(), cache, nodeCount, draw: spy.draw, candidates, candidateCount: 1,
    })
    expect(spy.labels()).toEqual(['one'])
  })
})

// ---------------------------------------------------------------------------------------------
// renderEdgeLabelPass — :fp sigma.ts:1090-1154
// ---------------------------------------------------------------------------------------------

describe('renderEdgeLabelPass', () => {
  const nodes: NodeSpec[] = [
    { x: -100, y: 0, size: 8, label: 'a' },
    { x: 100, y: 0, size: 6, label: 'b' },
    { x: 0, y: 100, size: 4, label: 'c', hidden: true },
  ]

  it('clears its own canvas every pass (:fp sigma.ts:1096)', () => {
    const view = createRecordingCtx2d({ width: WIDTH, height: HEIGHT })
    const { cache, nodeCount } = cacheOf(nodes)
    const spy = edgeSpy()

    renderEdgeLabelPass(view.ctx, {
      frame: frameAt(),
      cache,
      nodeCount,
      graph: edgeSource([]),
      hoveredNodeIndex: -1,
      draw: spy.draw,
    })

    expect(view.calls[0].name).toBe('clearRect')
    expect(view.calls[0].args).toEqual([0, 0, WIDTH, HEIGHT])
  })

  it('selects forced edges ∪ edges adjacent to the hovered node, and nothing else', () => {
    const { cache, nodeCount } = cacheOf(nodes)
    const spy = edgeSpy()
    const graph = edgeSource([
      { source: 0, target: 1, key: 'forced', attributes: { label: 'F', size: 2, forceLabel: true } },
      { source: 1, target: 0, key: 'plain', attributes: { label: '', size: 2, forceLabel: false } },
    ])

    renderEdgeLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(), cache, nodeCount, graph, hoveredNodeIndex: -1, draw: spy.draw,
    })
    expect(spy.keys()).toEqual(['forced'])

    // Hovering node 1 pulls the unforced edge in too (:fp core/labels.ts:144-145).
    const hoverSpy = edgeSpy()
    renderEdgeLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(), cache, nodeCount, graph, hoveredNodeIndex: 1, draw: hoverSpy.draw,
    })
    expect(hoverSpy.keys()).toEqual(['forced', 'plain'])
  })

  it('skips an edge with a hidden endpoint even when forced (:fp sigma.ts:1117)', () => {
    const { cache, nodeCount } = cacheOf(nodes)
    const spy = edgeSpy()
    const graph = edgeSource([
      { source: 0, target: 2, key: 'toHidden', attributes: { label: 'X', size: 2, forceLabel: true } },
      { source: 2, target: 1, key: 'fromHidden', attributes: { label: 'Y', size: 2, forceLabel: true } },
      { source: 0, target: 1, key: 'visible', attributes: { label: 'Z', size: 2, forceLabel: true } },
    ])

    renderEdgeLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(), cache, nodeCount, graph, hoveredNodeIndex: -1, draw: spy.draw,
    })

    expect(spy.keys()).toEqual(['visible'])
  })

  it('hands the painter scaled edge + endpoint sizes and projected endpoints (:fp sigma.ts:1130-1148)', () => {
    const { cache, nodeCount } = cacheOf(nodes)
    const spy = edgeSpy()
    const graph = edgeSource([
      { source: 0, target: 1, key: 'e0', attributes: { label: 'L', size: 4, forceLabel: true } },
    ])
    const frame = frameAt(4) // /2

    renderEdgeLabelPass(createRecordingCtx2d().ctx, {
      frame, cache, nodeCount, graph, hoveredNodeIndex: -1, draw: spy.draw,
    })

    const [seen] = spy.seen
    expect(seen.edge).toEqual({ key: 'e0', label: 'L', forceLabel: true, size: 2 })
    const sourceOracle = worldToViewport({ x: -100, y: 0 }, frame)
    expect(seen.source.x).toBeCloseTo(sourceOracle.x, 3)
    expect(seen.source.y).toBeCloseTo(sourceOracle.y, 3)
    expect(seen.source.size).toBe(4) // 8 / sqrt(4)
    expect(seen.target.size).toBe(3) // 6 / sqrt(4)
  })

  it('never reads endpoints beyond nodeCount (stale tail on the edge side too)', () => {
    const { cache, nodeCount } = cacheOf([nodes[0], nodes[1]], [{ x: 500, y: 500, label: 'ghost' }])
    const spy = edgeSpy()
    const graph = edgeSource([
      { source: 0, target: 2, key: 'toGhost', attributes: { label: 'G', size: 2, forceLabel: true } },
      { source: 0, target: 1, key: 'live', attributes: { label: 'L', size: 2, forceLabel: true } },
    ])

    renderEdgeLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(), cache, nodeCount, graph, hoveredNodeIndex: -1, draw: spy.draw,
    })

    expect(spy.keys()).toEqual(['live'])
  })

  // --- the candidate path (the one-loop frame assembly's output) -----------------------------
  it('DIFFERENTIAL: a candidate list paints exactly what the full CSR scan paints', () => {
    const { cache, nodeCount } = cacheOf(nodes)
    const edges = [
      { source: 0, target: 1, key: 'f0', attributes: { label: 'F0', size: 2, forceLabel: true } },
      { source: 1, target: 0, key: 'plain', attributes: { label: '', size: 2, forceLabel: false } },
      { source: 0, target: 1, key: 'f1', attributes: { label: 'F1', size: 3, forceLabel: true } },
    ]
    const scan = edgeSpy()
    renderEdgeLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(), cache, nodeCount, graph: edgeSource(edges), hoveredNodeIndex: -1, draw: scan.draw,
    })
    const candidate = edgeSpy()
    renderEdgeLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(),
      cache,
      nodeCount,
      graph: randomAccessEdgeSource(edges),
      hoveredNodeIndex: -1,
      draw: candidate.draw,
      // What the assembly's edge pass produced: the forced edges, in CSR order.
      candidates: new Int32Array([0, 2]),
      candidateCount: 2,
    })
    expect(candidate.keys()).toEqual(scan.keys())
    expect(candidate.seen).toEqual(scan.seen)
  })

  it('a candidate list of one paints one — the !alwaysShowEdgeLabels hovered-edge case', () => {
    const { cache, nodeCount } = cacheOf(nodes)
    const edges = [
      { source: 0, target: 1, key: 'other', attributes: { label: 'O', size: 2, forceLabel: true } },
      { source: 1, target: 0, key: 'hovered', attributes: { label: 'H', size: 2, forceLabel: true } },
    ]
    const spy = edgeSpy()
    renderEdgeLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(),
      cache,
      nodeCount,
      graph: randomAccessEdgeSource(edges),
      hoveredNodeIndex: -1,
      draw: spy.draw,
      candidates: new Int32Array([1]),
      candidateCount: 1,
    })
    expect(spy.keys()).toEqual(['hovered'])
  })

  it('candidates still face every gate: a hidden endpoint or an unforced edge paints nothing', () => {
    const { cache, nodeCount } = cacheOf(nodes)
    const edges = [
      { source: 0, target: 2, key: 'toHidden', attributes: { label: 'X', size: 2, forceLabel: true } },
      { source: 1, target: 0, key: 'unforced', attributes: { label: 'U', size: 2, forceLabel: false } },
    ]
    const spy = edgeSpy()
    renderEdgeLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(),
      cache,
      nodeCount,
      graph: randomAccessEdgeSource(edges),
      hoveredNodeIndex: -1,
      draw: spy.draw,
      candidates: new Int32Array([0, 1]),
      candidateCount: 2,
    })
    expect(spy.keys()).toEqual([])
  })

  it('falls back to the full scan when the source has no random access', () => {
    const { cache, nodeCount } = cacheOf(nodes)
    const spy = edgeSpy()
    renderEdgeLabelPass(createRecordingCtx2d().ctx, {
      frame: frameAt(),
      cache,
      nodeCount,
      graph: edgeSource([
        { source: 0, target: 1, key: 'e0', attributes: { label: 'L', size: 2, forceLabel: true } },
      ]),
      hoveredNodeIndex: -1,
      draw: spy.draw,
      candidates: new Int32Array([0]),
      candidateCount: 1,
    })
    expect(spy.keys()).toEqual(['e0'])
  })
})

// ---------------------------------------------------------------------------------------------
// renderHoverPass — :fp sigma.ts:1157-1204 (the 2D half; the hoverNodes GL context is dropped)
// ---------------------------------------------------------------------------------------------

describe('renderHoverPass', () => {
  const nodes: NodeSpec[] = [
    { x: 20, y: -40, size: 9, label: '', hoverLabel: 'Node A', color: '#aa0000' },
    { x: 0, y: 0, size: 5, label: 'B', hoverLabel: 'Node B', hidden: true },
  ]

  it('does NOT clear — it composites on top of the labels sharing the overlay canvas', () => {
    const view = createRecordingCtx2d()
    const { cache, nodeCount } = cacheOf(nodes)
    const spy = labelSpy()

    const painted = renderHoverPass(view.ctx, {
      frame: frameAt(), cache, nodeCount, hoveredIndex: 0, draw: spy.draw,
    })

    expect(painted).toBe(true)
    expect(view.callsNamed('clearRect')).toHaveLength(0)
  })

  it('projects and scales the hovered node and carries both label channels', () => {
    const { cache, nodeCount } = cacheOf(nodes)
    const spy = labelSpy()
    const frame = frameAt(4)

    renderHoverPass(createRecordingCtx2d().ctx, {
      frame, cache, nodeCount, hoveredIndex: 0, draw: spy.draw,
    })

    const oracle = worldToViewport({ x: 20, y: -40 }, frame)
    expect(spy.seen[0].x).toBeCloseTo(oracle.x, 3)
    expect(spy.seen[0].y).toBeCloseTo(oracle.y, 3)
    expect(spy.seen[0].size).toBe(4.5) // 9 / sqrt(4)
    expect(spy.seen[0].label).toBe('')
    expect(spy.seen[0].hoverLabel).toBe('Node A')
    expect(spy.seen[0].color).toBe('#aa0000')
  })

  it('paints nothing for no hover, a hidden node, or an index past the live count', () => {
    const { cache, nodeCount } = cacheOf(nodes, [{ x: 1, y: 1, hoverLabel: 'ghost' }])
    const spy = labelSpy()
    const args = { frame: frameAt(), cache, nodeCount, draw: spy.draw }

    expect(renderHoverPass(createRecordingCtx2d().ctx, { ...args, hoveredIndex: -1 })).toBe(false)
    expect(renderHoverPass(createRecordingCtx2d().ctx, { ...args, hoveredIndex: 1 })).toBe(false)
    expect(renderHoverPass(createRecordingCtx2d().ctx, { ...args, hoveredIndex: 2 })).toBe(false)
    expect(spy.seen).toHaveLength(0)
  })

  it('drives the real hover painter: halo + disc + ring, then the label box', async () => {
    const { drawLabel, drawNode } = await import('../graph/draw.ts')
    const view = createRecordingCtx2d()
    const { cache, nodeCount } = cacheOf([{ x: 0, y: 0, size: 10, hoverLabel: 'Hovered' }])

    renderHoverPass(view.ctx, {
      frame: frameAt(),
      cache,
      nodeCount,
      hoveredIndex: 0,
      draw: (ctx, data) => {
        const labelData = { ...data, label: data.hoverLabel ?? data.label }
        drawNode(ctx, labelData, true)
        drawLabel(ctx, labelData, '#111', '#fff', true)
      },
    })

    // highlighted: the 0.22-alpha halo at size+7, the disc at size, the ring at size+2.
    expect(view.callsNamed('arc').map(c => c.args[2])).toEqual([17, 10, 12])
    expect(view.texts()).toEqual(['Hovered'])
  })
})
