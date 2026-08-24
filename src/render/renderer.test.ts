// The owned renderer façade, driven entirely through injected stubs — no jsdom, no real GL, no
// real canvas. The `RendererEnv` seam is what makes that possible: every DOM/browser touch the
// renderer makes goes through it, so the harness below IS the browser as far as these tests are
// concerned.
//
// Fork citations in the assertions point at `sigma.ts`.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { describe, it, expect, vi } from 'vitest'
import { GraphRenderer, LAYER_ORDER, type LayerElementLike, type RendererEnv, type RendererHost } from './renderer.ts'
import { createRecordingGl, type RecordingView } from './glTestStub.ts'
import { createRecordingCtx2d, type Recording2dView } from './canvas2dTestStub.ts'
import { createStyleResolver } from './styleResolver.ts'
import { GraphStore } from '../graph/graphStore.ts'
import type { PipelineEdgeAttrs, PipelineNodeAttrs } from './displayPipeline.ts'
import { Camera } from './camera.ts'
import { createRafLoop } from '../lib/rafLoop.ts'
import { worldMatrixFromFrame, getViewportZoomedState, viewportToFramedGraph, type BBoxLike } from './viewTransform.ts'
import type { GraphNode } from '../types/graph.ts'
import type { EdgeLabelData, EdgeLabelNodeData, LabelData } from '../graph/draw.ts'

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

interface StubLayer {
  id: string
  tag: string
  style: Record<string, string>
  attributes: Record<string, string>
  removeCount: number
}

function makeHarness(options: { width?: number; height?: number; pixelRatio?: number } = {}) {
  const host = {
    offsetWidth: options.width ?? 800,
    offsetHeight: options.height ?? 600,
  } as { offsetWidth: number; offsetHeight: number } & RendererHost

  const layers: StubLayer[] = []
  const appendOrder: string[] = []
  const gls = new Map<string, RecordingView>()
  const ctxs = new Map<string, Recording2dView>()
  let pixelRatio = options.pixelRatio ?? 1
  let resizeCallback: (() => void) | null = null
  let dprCallback: (() => void) | null = null
  const disposed: string[] = []

  const env: RendererEnv = {
    createLayer(tag, id) {
      const layer: StubLayer = { id, tag, style: { position: 'absolute' }, attributes: {}, removeCount: 0 }
      layers.push(layer)
      const element = {
        style: layer.style,
        setAttribute(name: string, value: string) { layer.attributes[name] = value },
        remove() { layer.removeCount += 1 },
        getContext(kind: string) {
          if (kind === '2d') {
            const view = createRecordingCtx2d()
            ctxs.set(id, view)
            return view.ctx
          }
          if (kind === 'webgl2') {
            const view = createRecordingGl()
            gls.set(id, view)
            return view.gl
          }
          return null
        },
      }
      return element as unknown as LayerElementLike
    },
    appendLayer() {
      appendOrder.push(layers[layers.length - 1].id)
    },
    getPixelRatio: () => pixelRatio,
    observeResize(callback) {
      resizeCallback = callback
      return () => { disposed.push('resize'); resizeCallback = null }
    },
    observeDevicePixelRatio(callback) {
      dprCallback = callback
      return () => { disposed.push('dpr'); dprCallback = null }
    },
  }

  return {
    host,
    env,
    layers,
    appendOrder,
    disposed,
    gl: (id: 'edges' | 'nodes') => gls.get(id)!,
    ctx: (id: 'edgeLabels' | 'overlay') => ctxs.get(id)!,
    layer: (id: string) => layers.find(l => l.id === id)!,
    setPixelRatio(value: number) { pixelRatio = value },
    fireResize() { resizeCallback?.() },
    fireDprChange() { dprCallback?.() },
    get hasResizeObserver() { return resizeCallback !== null },
    get hasDprObserver() { return dprCallback !== null },
  }
}

function graphNode(id: string): GraphNode {
  return { id, name: id, label: id }
}

/** Nodes a(0,0), b(40,30) with one edge a->b carrying a forced label. A single-node graph gets no
 *  edges at all — which is what makes it a real test of setGraph's hover reset. */
function buildGraph(keys: string[] = ['a', 'b']) {
  const nodes = keys.map((key, i) => ({ key, attributes: { x: i * 40, y: i * 30, nodeType: 'leaf' } as PipelineNodeAttrs }))
  const hasEdge = keys.length > 1
  return new GraphStore<PipelineNodeAttrs, PipelineEdgeAttrs>({
    directed: true,
    nodes,
    csr: hasEdge
      ? { indptr: [0, 1, 1], indices: [1], edgeIds: [0] }
      : { indptr: [0, 0], indices: [], edgeIds: [] },
    edgeAttributes: hasEdge ? [{ color: '#ff0000', size: 2, label: 'E', forceLabel: true }] : [],
    edgeKeys: hasEdge ? ['a->b'] : [],
  })
}

function makeResolver(graph: GraphStore<PipelineNodeAttrs, PipelineEdgeAttrs>) {
  return createStyleResolver({
    lookupNode: id => (graph.hasNode(id) ? graphNode(id) : undefined),
    getNodeDisplayName: n => n.name,
    getNodeSize: () => 10,
    getNodeColor: () => '#112233',
    sizeOf: () => undefined,
    colorOf: () => undefined,
    hasForcedLabel: () => true, // everything is labelled, so the label pass has work to do
    isNewlyExpanded: () => false,
    getFocusedNodeId: () => null,
  })
}

const BBOX: BBoxLike = { x: [-100, 100], y: [-100, 100] }

function makeRenderer(harness: ReturnType<typeof makeHarness>, over: { camera?: Camera; graph?: ReturnType<typeof buildGraph> } = {}) {
  const graph = over.graph ?? buildGraph()
  const labels: LabelData[] = []
  const hovers: LabelData[] = []
  const edges: Array<{ edge: EdgeLabelData; source: EdgeLabelNodeData; target: EdgeLabelNodeData }> = []
  const renderer = new GraphRenderer(graph, harness.host, {
    style: makeResolver(graph),
    drawLabel: (_c, data) => { labels.push({ ...data }) },
    drawHover: (_c, data) => { hovers.push({ ...data }) },
    drawEdgeLabel: (_c, edge, source, target) => { edges.push({ edge: { ...edge }, source: { ...source }, target: { ...target } }) },
    env: harness.env,
    camera: over.camera,
  })
  return { renderer, graph, labels, hovers, edges }
}

// ---------------------------------------------------------------------------------------------
// Layer stack (:fp sigma.ts:207-213)
// ---------------------------------------------------------------------------------------------

describe('GraphRenderer layers', () => {
  it('creates and appends exactly six layers in the fork z-order (plus the voronoi underlay)', () => {
    const harness = makeHarness()
    makeRenderer(harness)

    expect(harness.layers.map(l => l.id)).toEqual([...LAYER_ORDER])
    // Voronoi is first (furthest back, under the GL edges); the mouse layer is last and is a
    // div, not a canvas. Edge labels still sit UNDER the node discs.
    expect(harness.appendOrder).toEqual(['voronoi', 'edges', 'edgeLabels', 'nodes', 'overlay', 'mouse'])
    expect(harness.layers.map(l => l.tag)).toEqual(['canvas', 'canvas', 'canvas', 'canvas', 'canvas', 'div'])
  })

  it('gives the mouse layer the fork\'s touch-action/user-select block (:fp sigma.ts:213)', () => {
    const harness = makeHarness()
    const { renderer } = makeRenderer(harness)

    expect(harness.layer('mouse').style.touchAction).toBe('none')
    expect(harness.layer('mouse').style.userSelect).toBe('none')
    expect(renderer.getMouseLayer()).toBeDefined()
  })

  it('enables premultiplied-alpha blending on BOTH GL contexts at construction', () => {
    const harness = makeHarness()
    makeRenderer(harness)

    for (const id of ['edges', 'nodes'] as const) {
      const gl = harness.gl(id)
      // blendFunc(ONE, ONE_MINUS_SRC_ALPHA) :fp sigma.ts:1715, then enable(BLEND) — the fork does
      // the enable per draw (program.ts:323) only because its dead picking path disabled it.
      expect(gl.callsNamed('blendFunc')[0].args).toEqual([1, 0x0303])
      expect(gl.callsNamed('enable')[0].args).toEqual([0x0be2])
    }
  })
})

// ---------------------------------------------------------------------------------------------
// Resize / DPR (:fp sigma.ts:1976-2041)
// ---------------------------------------------------------------------------------------------

describe('GraphRenderer resize', () => {
  it('sizes CSS style in CSS px and the backing store in device px, and sets the GL viewport', () => {
    const harness = makeHarness({ width: 800, height: 600, pixelRatio: 2 })
    makeRenderer(harness)

    for (const layer of harness.layers) {
      expect(layer.style.width).toBe('800px')
      expect(layer.style.height).toBe('600px')
    }
    expect(harness.layer('overlay').attributes).toEqual({ width: '1600', height: '1200' })
    expect(harness.layer('mouse').attributes).toEqual({}) // the div has no backing store
    expect(harness.gl('nodes').callsNamed('viewport')[0].args).toEqual([0, 0, 1600, 1200])
  })

  it('re-applies ctx.scale(dpr, dpr) after EVERY canvas resize, and only when dpr !== 1', () => {
    const hiDpi = makeHarness({ pixelRatio: 2 })
    makeRenderer(hiDpi)
    // Setting width/height resets the 2D transform, so the scale must ride along every resize.
    expect(hiDpi.ctx('overlay').callsNamed('scale')[0].args).toEqual([2, 2])
    expect(hiDpi.ctx('edgeLabels').callsNamed('scale')).toHaveLength(1)

    const normal = makeHarness({ pixelRatio: 1 })
    makeRenderer(normal)
    // :fp sigma.ts:2020 — the fork guards with `pixelRatio !== 1`; identity is already right.
    expect(normal.ctx('overlay').callsNamed('scale')).toHaveLength(0)
  })

  it('clamps a zero-sized container to 1px instead of throwing (allowInvalidContainer)', () => {
    const harness = makeHarness({ width: 0, height: 0 })
    const { renderer } = makeRenderer(harness)

    expect(renderer.getDimensions()).toEqual({ width: 1, height: 1 })
  })

  it('early-returns when nothing changed, and re-sizes when forced (:fp sigma.ts:2005)', () => {
    const harness = makeHarness()
    const { renderer } = makeRenderer(harness)
    const before = harness.gl('nodes').callsNamed('viewport').length

    expect(renderer.resize()).toBe(false)
    expect(harness.gl('nodes').callsNamed('viewport')).toHaveLength(before)

    expect(renderer.resize(true)).toBe(true)
    expect(harness.gl('nodes').callsNamed('viewport')).toHaveLength(before + 1)
  })

  it('re-sizes on a DPR change at unchanged CSS size (the deliberate divergence from the fork)', () => {
    const harness = makeHarness({ pixelRatio: 1 })
    const { renderer } = makeRenderer(harness)

    harness.setPixelRatio(3)
    expect(renderer.resize()).toBe(true)
    expect(harness.layer('overlay').attributes).toEqual({ width: '2400', height: '1800' })
    expect(renderer.getPixelRatio()).toBe(3)
    // The re-applied scale rides the DPR change too.
    expect(harness.ctx('overlay').callsNamed('scale').at(-1)!.args).toEqual([3, 3])
  })

  it('emits `resize` and answers the observers wired at construction', () => {
    const harness = makeHarness()
    const { renderer } = makeRenderer(harness)
    const seen = vi.fn()
    renderer.on('resize', seen)

    harness.host.offsetWidth = 1000
    harness.fireResize()
    expect(seen).toHaveBeenCalledTimes(1)
    expect(renderer.getDimensions().width).toBe(1000)

    harness.setPixelRatio(2)
    harness.fireDprChange()
    expect(seen).toHaveBeenCalledTimes(2)
  })
})

// ---------------------------------------------------------------------------------------------
// render()
// ---------------------------------------------------------------------------------------------

describe('GraphRenderer render', () => {
  it('consumes the view frame set by setViewFrame as the next render\'s u_matrix', () => {
    const harness = makeHarness()
    const { renderer } = makeRenderer(harness)
    renderer.setViewFrame(BBOX)
    renderer.getCamera().setState({ ratio: 2, x: 0.6 })

    renderer.render()

    const expected = worldMatrixFromFrame({
      bbox: BBOX,
      camera: renderer.getCamera().getState(),
      dimensions: renderer.getDimensions(),
      padding: renderer.getStagePadding(),
    })
    const uploaded = harness.gl('nodes').callsNamed('uniformMatrix3fv').at(-1)!.args[2] as Float32Array
    expect(Array.from(uploaded)).toEqual(Array.from(expected))
  })

  it('draws body → head on the shared edges context and unbinds after EACH draw', () => {
    const harness = makeHarness()
    const { renderer } = makeRenderer(harness)
    renderer.setViewFrame(BBOX)

    renderer.render()

    // Two draws on one context; between/after them the divisors go back to 0 and the arrays are
    // disabled — the reason the fork has unbindProgram (program.ts:234-241).
    const edges = harness.gl('edges')
    const sequence = edges.calls
      .filter(c => c.name === 'drawArraysInstanced' || c.name === 'vertexAttribDivisor')
      .map(c => `${c.name}:${c.args[1]}`)
    const draws = sequence.filter(s => s.startsWith('drawArraysInstanced'))
    expect(draws).toHaveLength(2)
    // After the last draw, every instance divisor written is a 0 (the unbind).
    const afterLastDraw = sequence.slice(sequence.lastIndexOf(draws[1]) + 1)
    expect(afterLastDraw.length).toBeGreaterThan(0)
    expect(afterLastDraw.every(s => s === 'vertexAttribDivisor:0')).toBe(true)
    expect(edges.callsNamed('disableVertexAttribArray').length).toBeGreaterThan(0)
  })

  it('clears both GL contexts every render', () => {
    const harness = makeHarness()
    const { renderer } = makeRenderer(harness)
    renderer.setViewFrame(BBOX)

    renderer.render()
    renderer.render()

    expect(harness.gl('edges').callsNamed('clear').map(c => c.args[0])).toEqual([0x4000, 0x4000])
    expect(harness.gl('nodes').callsNamed('clear')).toHaveLength(2)
  })

  it('clears everything and draws nothing when no view frame has been pinned', () => {
    const harness = makeHarness()
    const { renderer, labels } = makeRenderer(harness)

    renderer.render()

    expect(harness.gl('nodes').callsNamed('clear')).toHaveLength(1)
    expect(harness.gl('nodes').callsNamed('drawArraysInstanced')).toHaveLength(0)
    expect(harness.ctx('overlay').callsNamed('clearRect')).toHaveLength(1)
    expect(harness.ctx('edgeLabels').callsNamed('clearRect')).toHaveLength(1)
    expect(labels).toHaveLength(0)
  })

  it('runs the three overlay passes in fork order and feeds them the display cache', () => {
    const harness = makeHarness()
    const { renderer, labels, edges, hovers } = makeRenderer(harness)
    renderer.setViewFrame(BBOX)
    renderer.setHoveredNode('b')

    renderer.render()

    expect(labels.map(l => l.label)).toEqual(['a', 'b'])
    expect(edges.map(e => e.edge.key)).toEqual(['a->b'])
    expect(hovers).toHaveLength(1)
    expect(hovers[0].hoverLabel).toBe('b')
  })

  // --- the assemble/paint split (the one-loop frame assembly) --------------------------------
  it('assembleFrame + paint == render, in the uploaded instance arrays', () => {
    const split = makeHarness()
    const a = makeRenderer(split)
    a.renderer.setViewFrame(BBOX)
    a.renderer.assembleFrame(null, null)
    a.renderer.paint()

    const whole = makeHarness()
    const b = makeRenderer(whole)
    b.renderer.setViewFrame(BBOX)
    b.renderer.render()

    for (const context of ['nodes', 'edges'] as const) {
      const uploads = (view: ReturnType<typeof makeHarness>) => view.gl(context)
        .callsNamed('bufferData')
        .map(call => Array.from(call.args[1] as Float32Array))
      expect(uploads(split)).toEqual(uploads(whole))
    }
    expect(a.labels.map(l => l.label)).toEqual(b.labels.map(l => l.label))
  })

  it('a bare paint() does the assembly ONCE and never again — draws are not dense work', () => {
    const harness = makeHarness()
    const graph = buildGraph()
    let resolves = 0
    const counting = createStyleResolver({
      lookupNode: id => (graph.hasNode(id) ? graphNode(id) : undefined),
      getNodeDisplayName: n => { resolves += 1; return n.name },
      getNodeSize: () => 10,
      getNodeColor: () => '#112233',
      sizeOf: () => undefined,
      colorOf: () => undefined,
      hasForcedLabel: () => true,
      isNewlyExpanded: () => false,
      getFocusedNodeId: () => null,
    })
    // The display-name lookup is memoized per node on GraphNode IDENTITY, and `graphNode(id)` builds
    // a fresh object per call, so this counts one resolve per node per PASS.
    const renderer = new GraphRenderer(graph, harness.host, {
      style: counting,
      drawLabel: () => {},
      drawHover: () => {},
      drawEdgeLabel: () => {},
      env: harness.env,
    })
    renderer.setViewFrame(BBOX)

    renderer.paint()
    const afterFirst = resolves
    expect(afterFirst).toBe(graph.order) // the free assembly a never-assembled renderer owes itself

    renderer.paint()
    renderer.paint()
    // THE GUARD THIS FILE EXISTS TO PIN: a frame that only repaints (a camera move, a re-pin, a
    // resize, a hover) resolves NOTHING. The buffers are raw world; only the matrix moved.
    expect(resolves).toBe(afterFirst)
  })

  it('the edge-label pass only considers the HOVERED edge when alwaysShowEdgeLabels is off', () => {
    const harness = makeHarness()
    const graph = buildGraph()
    const edges: string[] = []
    let showAll = true
    const renderer = new GraphRenderer(graph, harness.host, {
      style: makeResolver(graph),
      drawLabel: () => {},
      drawHover: () => {},
      drawEdgeLabel: (_c, edge) => { edges.push(edge.key ?? '') },
      showAllEdgeLabels: () => showAll,
      env: harness.env,
    })
    renderer.setViewFrame(BBOX)

    renderer.render()
    expect(edges).toEqual(['a->b']) // the forced candidate

    showAll = false
    edges.length = 0
    renderer.render()
    expect(edges).toEqual([]) // nothing hovered -> the painter could not have drawn anything

    renderer.setHoveredEdge('a->b')
    renderer.render()
    expect(edges).toEqual(['a->b'])
  })

  it('paints no hover for a node the graph does not have', () => {
    const harness = makeHarness()
    const { renderer, hovers } = makeRenderer(harness)
    renderer.setViewFrame(BBOX)
    renderer.setHoveredNode('ghost')

    renderer.render()

    expect(hovers).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------------------------
// renderHighlightsOnly()
// ---------------------------------------------------------------------------------------------

describe('GraphRenderer renderHighlightsOnly', () => {
  it('touches ONLY the two canvases — no GL call of any kind', () => {
    const harness = makeHarness()
    const { renderer, labels, hovers, edges } = makeRenderer(harness)
    renderer.setViewFrame(BBOX)
    renderer.render()

    const glBefore = harness.gl('nodes').calls.length + harness.gl('edges').calls.length
    labels.length = 0
    hovers.length = 0
    edges.length = 0
    renderer.setHoveredNode('a')
    renderer.renderHighlightsOnly()

    expect(harness.gl('nodes').calls.length + harness.gl('edges').calls.length).toBe(glBefore)
    // The merged overlay canvas means the labels are repainted under the hover (see the method's
    // note) — the fork's cheap path repainted hover + edge labels only.
    expect(labels).toHaveLength(2)
    expect(hovers).toHaveLength(1)
    expect(edges).toHaveLength(1)
  })

  it('does nothing before a view frame is pinned', () => {
    const harness = makeHarness()
    const { renderer, labels } = makeRenderer(harness)

    renderer.renderHighlightsOnly()

    expect(labels).toHaveLength(0)
    expect(harness.ctx('overlay').callsNamed('clearRect')).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------------------------
// Graph swap, camera, captor port
// ---------------------------------------------------------------------------------------------

describe('GraphRenderer graph + camera', () => {
  it('setGraph drops hover state the new graph cannot honour (:fp sigma.ts:1802-1804)', () => {
    const harness = makeHarness()
    const { renderer } = makeRenderer(harness)
    renderer.setHoveredNode('b')
    renderer.setHoveredEdge('a->b')

    renderer.setGraph(buildGraph(['a']))

    expect(renderer.getHoveredNode()).toBeNull()
    expect(renderer.getHoveredEdge()).toBeNull()
  })

  it('setGraph keeps hover that survives the swap, and is a no-op for the same graph', () => {
    const harness = makeHarness()
    const { renderer, graph } = makeRenderer(harness)
    renderer.setHoveredNode('a')

    renderer.setGraph(buildGraph(['a', 'b']))
    expect(renderer.getHoveredNode()).toBe('a')

    const current = renderer.getGraph()
    renderer.setGraph(current)
    expect(renderer.getGraph()).toBe(current)
    expect(current).not.toBe(graph)
  })

  it('getViewFrame is null until a bbox is pinned, then tracks the LIVE camera', () => {
    const harness = makeHarness()
    const { renderer } = makeRenderer(harness)
    expect(renderer.getViewFrame()).toBeNull()

    renderer.setViewFrame(BBOX)
    renderer.getCamera().setState({ ratio: 3, x: 0.25 })
    const frame = renderer.getViewFrame()!

    expect(frame.bbox).toBe(BBOX)
    expect(frame.camera.ratio).toBe(3)
    expect(frame.camera.x).toBe(0.25)
    expect(frame.dimensions).toEqual({ width: 800, height: 600 })
  })

  it('getCaptorPort maps through the owned camera and viewTransform', () => {
    const harness = makeHarness()
    const { renderer } = makeRenderer(harness)
    renderer.setViewFrame(BBOX)
    const port = renderer.getCaptorPort()

    expect(port.getCamera()).toBe(renderer.getCamera())
    expect(port.getDimensions()).toEqual({ width: 800, height: 600 })

    const frame = { bbox: BBOX, camera: renderer.getCamera().getState(), dimensions: { width: 800, height: 600 }, padding: renderer.getStagePadding() }
    expect(port.viewportToFramedGraph({ x: 120, y: 90 })).toEqual(viewportToFramedGraph({ x: 120, y: 90 }, frame))
    expect(port.getViewportZoomedState({ x: 120, y: 90 }, 0.5))
      .toEqual(getViewportZoomedState({ x: 120, y: 90 }, 0.5, frame))
  })
})

// ---------------------------------------------------------------------------------------------
// kill() — StrictMode discipline
// ---------------------------------------------------------------------------------------------

describe('GraphRenderer kill', () => {
  it('releases observers, programs, contexts and elements, and is idempotent', () => {
    const harness = makeHarness()
    const { renderer } = makeRenderer(harness)
    renderer.setViewFrame(BBOX)
    renderer.render()

    renderer.kill()

    expect(harness.disposed.sort()).toEqual(['dpr', 'resize'])
    expect(harness.hasResizeObserver).toBe(false)
    expect(harness.hasDprObserver).toBe(false)
    // Three programs, each deleting its program object and its two buffers.
    expect(harness.gl('edges').callsNamed('deleteProgram')).toHaveLength(2)
    expect(harness.gl('nodes').callsNamed('deleteProgram')).toHaveLength(1)
    expect(harness.gl('edges').callsNamed('deleteBuffer')).toHaveLength(4)
    expect(harness.layers.every(l => l.removeCount === 1)).toBe(true)

    renderer.kill()
    expect(harness.layers.every(l => l.removeCount === 1)).toBe(true)
  })

  it('cancels the camera\'s live tween, so a killed renderer leaves the rAF store empty', () => {
    // A manual scheduler so the tween never touches a real rAF (same shape as camera.test.ts).
    const store = createRafLoop({ request: () => 1, cancel: () => {}, now: () => 0 })
    const camera = new Camera(store)
    const harness = makeHarness()
    const { renderer } = makeRenderer(harness, { camera })

    void camera.animate({ ratio: 4 }, { duration: 500 })
    expect(store.size).toBe(1)

    renderer.kill()
    expect(store.size).toBe(0)
    expect(camera.isAnimated()).toBe(false)
  })

  it('is inert after kill: render() and renderHighlightsOnly() draw nothing', () => {
    const harness = makeHarness()
    const { renderer, labels } = makeRenderer(harness)
    renderer.setViewFrame(BBOX)
    renderer.kill()

    renderer.render()
    renderer.renderHighlightsOnly()

    expect(labels).toHaveLength(0)
    expect(renderer.isKilled()).toBe(true)
  })

  it('survives construct → kill → construct on the SAME host (StrictMode double-mount)', () => {
    const harness = makeHarness()
    const first = makeRenderer(harness)
    first.renderer.kill()

    const second = makeRenderer(harness)
    second.renderer.setViewFrame(BBOX)
    second.renderer.render()

    expect(second.labels.map(l => l.label)).toEqual(['a', 'b'])
    // Twelve layers created in total, six of them removed — exactly the first renderer's.
    expect(harness.layers).toHaveLength(12)
    expect(harness.layers.filter(l => l.removeCount === 1)).toHaveLength(6)
    expect(harness.hasResizeObserver).toBe(true)
  })
})
