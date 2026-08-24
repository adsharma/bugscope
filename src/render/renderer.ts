// THE OWNED RENDERER FAÇADE (docs/sigma-ectomy-plan.md Part 3 renderer.ts + Part 4 E4 s2).
//
// `GraphRenderer` is what `new Sigma(...)` becomes at E5: it owns the layer stack, the two GL
// contexts and their three programs, the display pipeline, the two 2D overlay canvases, the owned
// Camera, and the resize/DPR discipline. It owns NO scheduling — the plan's hard rule ("No
// internal scheduling of any kind", Part 3). `render()` is synchronous and happens exactly when
// the app's single rAF frame calls it (step 6 of the frame, Part 7).
//
// Fork sources, cited at each site: layer stack sigma.ts:207-213 · createLayer :1608-1637 ·
// createWebGLContext :1682-1724 · killLayer :1734-1752 · render() :1258-1337 · clear() :2046-2060 ·
// resize() :1976-2041 · setGraph :1798-1821.
//
// ───────────────────────────────────────────────────────────────────────────────────────────────
// THE FAÇADE BOUNDARY: CAPTORS AND THE DISPATCHER STAY OUTSIDE.
//
// The plan's sketch lists `getMouseCaptor()` / `events` on the façade. They are NOT here, and the
// plan's own escape clause ("the façade sketch is intent, not letter") is why. The deciding facts:
//
//   * The InteractionDispatcher needs a PickCache, and a PickCache needs `getSurface` (the label
//     flex surface), `sizeOf` (the StyleResolver's), `getFrame` and `getGraph`
//     (GraphView.tsx:1653-1670). Three of those four are APP state that has nothing to do
//     with rendering. Pulling them through the renderer's constructor would make the façade's
//     signature a funnel for the component's refs — more E5 diff, not less.
//   * Today those four objects (port, pickCache, captors, dispatcher) are already constructed
//     ADJACENTLY in GraphView (:1644-1683) and E3 proved that shape. Leaving them there makes
//     the E5 diff for that whole region exactly one line: the element the captors mount on.
//   * Tests stay honest: the renderer's tests never have to stand up a fake pick surface, and the
//     captor/dispatcher tests keep their existing pure harness.
//
// What the façade DOES provide so the outside wiring stays a one-liner:
//   * `getMouseLayer()` — the element to mount both captors on (replaces today's
//     `(renderer as unknown as {elements}).elements.mouse` cast, GraphView.tsx:1673).
//   * `getCaptorPort()` — a ready CaptorPort backed by the owned Camera + viewTransform (replaces
//     the port literal at :1645-1650, which today delegates into sigma's own methods).
//   * `setHoveredNode()` / `setHoveredEdge()` — where the dispatcher's enter/leave listeners write.
//     This is what KILLS the interim `hoverField.hoveredNode` bridge (:1712-1714): the hover state
//     lands on the renderer through a public setter instead of a private-field poke.
//
// E5 IMPLICATION, stated plainly: GraphView keeps constructing the port/pickCache/captors/
// dispatcher itself. If a later session wants them inside, the move is mechanical — the façade
// would grow the four PickCache callbacks as options and hand back the dispatcher.
// ───────────────────────────────────────────────────────────────────────────────────────────────
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { TypedEmitter } from '../input/captorUtils.ts'
import { Camera } from './camera.ts'
import { DisplayPipeline, getRenderParams, type FrameExtent, type NodeDisplayCache, type PipelineEdgeAttrs, type PipelineNodeAttrs } from './displayPipeline.ts'
import type { GlLike } from './glProgram.ts'
import { ArrowHeadProgram } from './programs/arrowHead.ts'
import { EdgeBodyProgram } from './programs/edgeBody.ts'
import { NodeDiscsProgram } from './programs/discs.ts'
import {
  renderEdgeLabelPass,
  renderHoverPass,
  renderLabelPass,
  type EdgeLabelPainter,
  type NodeHoverPainter,
  type NodeLabelPainter,
} from './overlay.ts'
import { STAGE_PADDING } from './settings.ts'
import {
  getViewportZoomedState,
  viewportToFramedGraph,
  type BBoxLike,
  type CameraStateLike,
  type DimensionsLike,
  type Point,
  type ViewFrame,
} from './viewTransform.ts'
import type { GraphStore } from '../graph/graphStore.ts'
import type { StyleResolver } from './styleResolver.ts'

// ---------------------------------------------------------------------------------------------
// The injected environment — every DOM/browser touch the renderer makes, behind one interface.
// ---------------------------------------------------------------------------------------------

/** The style properties the renderer writes. A real `CSSStyleDeclaration` satisfies this. */
export interface RendererLayerStyle {
  position: string
  width: string
  height: string
  touchAction?: string
  userSelect?: string
}

/** A layer element. A real HTMLCanvasElement / HTMLDivElement satisfies this. */
export interface LayerElementLike {
  style: RendererLayerStyle
  setAttribute(name: string, value: string): void
  remove(): void
  getContext?(contextId: string, options?: unknown): unknown
}

/** The container. Only its measured size is ever read — appending is the env's job, which is what
 *  keeps `appendChild`'s generic DOM signature out of this interface. */
export interface RendererHost {
  readonly offsetWidth: number
  readonly offsetHeight: number
}

/**
 * Everything outside pure computation. The default implementation (`createBrowserEnv`) is the only
 * place in `src/render` that names `document`, `window`, `ResizeObserver` or `matchMedia`; the
 * node tests inject a recording stub instead and drive resize/DPR events by hand.
 */
export interface RendererEnv {
  createLayer(tag: 'canvas' | 'div', id: string): LayerElementLike
  appendLayer(element: LayerElementLike): void
  /** :fp utils/index.ts getPixelRatio — `window.devicePixelRatio || 1`. */
  getPixelRatio(): number
  /** Observe CONTAINER size changes. Returns a disposer. */
  observeResize(callback: () => void): () => void
  /** Observe DEVICE PIXEL RATIO changes (monitor move, browser zoom). Returns a disposer. */
  observeDevicePixelRatio(callback: () => void): () => void
}

/** The GL surface the renderer itself touches, on top of what a program needs. */
export interface RendererGl extends GlLike {
  COLOR_BUFFER_BIT?: number
  BLEND?: number
  ONE?: number
  ONE_MINUS_SRC_ALPHA?: number
  viewport?(x: number, y: number, width: number, height: number): void
  clear?(mask: number): void
  enable?(cap: number): void
  blendFunc?(sfactor: number, dfactor: number): void
}

/** The narrow surface the owned captors drive the camera through (structurally identical to
 *  `CaptorPort` in src/input/mouseCaptor.ts — declared here rather than imported so `src/render`
 *  keeps no dependency on `src/input`). */
export interface RendererCaptorPort {
  getCamera(): Camera
  viewportToFramedGraph(point: Point, override?: { cameraState?: CameraStateLike; viewportDimensions?: DimensionsLike }): Point
  getViewportZoomedState(target: Point, newRatio: number): CameraStateLike
  getDimensions(): DimensionsLike
  getStagePadding(): number
}

export type RendererGraph = GraphStore<PipelineNodeAttrs, PipelineEdgeAttrs>

export interface GraphRendererOptions {
  /** THE styling authority (styleResolver.ts). The pipeline's one node pass runs through it. */
  style: StyleResolver
  /** The three painters, exactly the shape sigma took them in as `defaultDraw*` settings. */
  drawLabel: NodeLabelPainter
  drawEdgeLabel: EdgeLabelPainter
  drawHover: NodeHoverPainter
  /**
   * Whether EVERY labelled edge is painted, or only the hovered one — the app's
   * `alwaysShowEdgeLabels` (schema mode). Read live, at paint time.
   *
   * It is here because it decides the edge-label pass's CANDIDATE SET, and that decision is the
   * difference between iterating the labelled edges and iterating one of them (see paintOverlays).
   * Absent, it reads `true`: consider every candidate, which is the pre-candidate behaviour and what
   * the renderer's own tests expect.
   */
  showAllEdgeLabels?: () => boolean
  /** Stage padding in CSS px. Defaults to the settings pin. */
  padding?: number
  /** Bring your own camera (tests, or a caller that wants different clamps). */
  camera?: Camera
  /** Override the browser environment (node tests). */
  env?: RendererEnv
}

/** DOM order IS z order — first appended is furthest back (:fp sigma.ts:207-213, preserving the
 *  fork's semantics with the `hovers` + `hoverNodes` layers collapsed into `overlay`, plan 1b).
 *  `voronoi` is the community-cell underlay (docs/render-voronoi.md): furthest back of all,
 *  under the GL edges, so cells tint the background rather than covering discs. */
export const LAYER_ORDER = ['voronoi', 'edges', 'edgeLabels', 'nodes', 'overlay', 'mouse'] as const
export type LayerId = (typeof LAYER_ORDER)[number]

// ---------------------------------------------------------------------------------------------
// The browser environment
// ---------------------------------------------------------------------------------------------

/** The real DOM/browser implementation. The only `document`/`window` reach in `src/render`. */
export function createBrowserEnv(container: HTMLElement): RendererEnv {
  return {
    createLayer(tag, id) {
      // :fp sigma.ts:1614-1623 createLayer — absolute positioning plus a per-layer class.
      const element = document.createElement(tag)
      element.style.position = 'absolute'
      element.setAttribute('class', `bugscope-${id}`)
      return element as unknown as LayerElementLike
    },
    appendLayer(element) {
      container.appendChild(element as unknown as Node)
    },
    getPixelRatio() {
      return window.devicePixelRatio || 1
    },
    observeResize(callback) {
      // The plan replaces the fork's window-resize listener (sigma.ts:405) with a ResizeObserver:
      // a graph panel can change size without the WINDOW changing size (a sidebar opening, a split
      // dragging), and window-resize misses every one of those.
      if (typeof ResizeObserver === 'undefined') {
        const onResize = () => callback()
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
      }
      const observer = new ResizeObserver(() => callback())
      observer.observe(container)
      return () => observer.disconnect()
    },
    observeDevicePixelRatio(callback) {
      // THE MATCHER IS DPR-SPECIFIC, so it must be RE-ARMED after every change: a query built for
      // "(resolution: 2dppx)" stops matching the moment the DPR leaves 2 and will never fire
      // again. Fires once, re-queries at the new ratio, listens again. (No fork equivalent —
      // sigma re-reads devicePixelRatio only when something else triggers a resize.)
      let matcher: MediaQueryList | null = null
      let disposed = false
      const onChange = () => {
        callback()
        arm()
      }
      const arm = () => {
        if (disposed || typeof window.matchMedia !== 'function') return
        matcher = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
        matcher.addEventListener('change', onChange, { once: true })
      }
      arm()
      return () => {
        disposed = true
        matcher?.removeEventListener('change', onChange)
        matcher = null
      }
    },
  }
}

// ---------------------------------------------------------------------------------------------
// GraphRenderer
// ---------------------------------------------------------------------------------------------

/** The façade's own events. Emitted on the owned `TypedEmitter` (input/captorUtils) — E6 moved
 *  this off node's `events` module, which only resolved in the browser bundle because the deleted
 *  sigma dependency dragged in the `events` polyfill. */
export interface RendererEvents {
  resize: () => void
}

export class GraphRenderer extends TypedEmitter<RendererEvents> {
  private graph: RendererGraph
  private readonly host: RendererHost
  private readonly env: RendererEnv
  private readonly options: GraphRendererOptions
  private readonly padding: number

  private readonly layers = new Map<LayerId, LayerElementLike>()
  private readonly canvasContexts = new Map<'voronoi' | 'edgeLabels' | 'overlay', CanvasRenderingContext2D>()
  private readonly glContexts = new Map<'edges' | 'nodes', RendererGl>()

  private readonly discs: NodeDiscsProgram
  private readonly body: EdgeBodyProgram
  private readonly head: ArrowHeadProgram
  private readonly pipeline = new DisplayPipeline()
  private readonly camera: Camera
  private voronoiPainter: ((ctx: CanvasRenderingContext2D, width: number, height: number) => void) | null = null

  private width = 0
  private height = 0
  private pixelRatio = 1

  private bbox: BBoxLike | null = null
  /** ONE reused ViewFrame — `getViewFrame()` hands out this very object (see its doc). */
  private readonly frame: ViewFrame = {
    bbox: { x: [0, 1], y: [0, 1] },
    camera: { x: 0.5, y: 0.5, ratio: 1, angle: 0 },
    dimensions: { width: 0, height: 0 },
    padding: STAGE_PADDING,
  }

  private hoveredNode: string | null = null
  private hoveredEdge: string | null = null
  /** Has the pipeline ever filled the buffers? (See `paint`'s free-assembly guard.) */
  private assembled = false
  /** The one-entry candidate list the edge-label pass gets when only the HOVERED edge can paint. */
  private readonly hoveredEdgeCandidate = new Int32Array(1)

  private readonly disposers: Array<() => void> = []
  private killed = false

  constructor(graph: RendererGraph, container: RendererHost, options: GraphRendererOptions) {
    super()
    this.graph = graph
    this.host = container
    this.options = options
    this.padding = options.padding ?? STAGE_PADDING
    this.frame.padding = this.padding
    // The cast is confined to the ONE path that omits `env`: a browser, where `container` is the
    // HTMLElement the component passed. Every test injects `env` and never reaches it.
    this.env = options.env ?? createBrowserEnv(container as unknown as HTMLElement)

    // ---- LAYERS, in DOM order (:fp sigma.ts:207-213) ----
    // gl-edges → canvas-edgeLabels → gl-nodes → canvas-overlay → div-mouse. Edge labels sit UNDER
    // the node discs, which is what stops a label from covering a node; the mouse div is last so
    // it takes every pointer event.
    for (const id of LAYER_ORDER) {
      const element = this.env.createLayer(id === 'mouse' ? 'div' : 'canvas', id)
      if (id === 'mouse') {
        // :fp sigma.ts:213 — the mouse layer's own style block. It lives here rather than in the
        // env because it is a RENDERER decision (the captors need the browser's own touch
        // gestures out of the way), not an environment detail.
        element.style.touchAction = 'none'
        element.style.userSelect = 'none'
      }
      this.layers.set(id, element)
      this.env.appendLayer(element)
    }

    this.glContexts.set('edges', this.createGl(this.layers.get('edges')!))
    this.canvasContexts.set('voronoi', this.create2d(this.layers.get('voronoi')!))
    this.canvasContexts.set('edgeLabels', this.create2d(this.layers.get('edgeLabels')!))
    this.glContexts.set('nodes', this.createGl(this.layers.get('nodes')!))
    this.canvasContexts.set('overlay', this.create2d(this.layers.get('overlay')!))

    // Initial size BEFORE the programs exist (:fp sigma.ts:216 — the constructor's `this.resize()`
    // precedes program registration), so the first `gl.viewport` lands on a sized backing store.
    this.resize(true)

    // ---- PROGRAMS. The edges context carries TWO programs; the nodes context one. ----
    const edgesGl = this.glContexts.get('edges')!
    this.body = new EdgeBodyProgram(edgesGl)
    this.head = new ArrowHeadProgram(edgesGl)
    this.discs = new NodeDiscsProgram(this.glContexts.get('nodes')!)

    this.camera = options.camera ?? new Camera()

    this.disposers.push(this.env.observeResize(() => { this.resize() }))
    this.disposers.push(this.env.observeDevicePixelRatio(() => { this.resize() }))
  }

  // -------------------------------------------------------------------------------------------
  // Context creation
  // -------------------------------------------------------------------------------------------

  /** :fp sigma.ts:1682-1724 createWebGLContext — webgl2, else webgl, else experimental-webgl.
   *  The picking framebuffer half of the fork's version has no successor (plan Part 3). */
  private createGl(canvas: LayerElementLike): RendererGl {
    const contextOptions = { preserveDrawingBuffer: false, antialias: false }
    const get = (name: string) => canvas.getContext?.(name, contextOptions) as RendererGl | null
    const gl = get('webgl2') ?? get('webgl') ?? get('experimental-webgl')
    if (!gl) throw new Error('GraphRenderer: could not acquire a WebGL context.')

    // :fp sigma.ts:1715 — premultiplied-alpha blending.
    gl.blendFunc?.(gl.ONE!, gl.ONE_MINUS_SRC_ALPHA!)
    // THE FORK ENABLES BLENDING PER DRAW (program.ts:317-323, `gl.enable(gl.BLEND)` inside
    // renderProgram) — but only because its picking path once DISABLED it between draws (the
    // commented-out original sits right there at :326-327). With picking deleted nothing in the
    // owned stack ever turns blending off, so enabling it once per context is equivalent and
    // takes a GL call out of every draw. Without it the discs' anti-aliased alpha edge would
    // composite opaque: this line is load-bearing, not tidying.
    gl.enable?.(gl.BLEND!)
    return gl
  }

  /** :fp sigma.ts:1661-1673 createCanvasContext. */
  private create2d(canvas: LayerElementLike): CanvasRenderingContext2D {
    const context = canvas.getContext?.('2d', { preserveDrawingBuffer: false, antialias: false })
    if (!context) throw new Error('GraphRenderer: could not acquire a 2D context.')
    return context as CanvasRenderingContext2D
  }

  // -------------------------------------------------------------------------------------------
  // Resize / DPR (:fp sigma.ts:1976-2041)
  // -------------------------------------------------------------------------------------------

  /**
   * Re-measure the container and re-size every layer. Returns whether anything changed.
   *
   * Three pieces of fork discipline are ported exactly:
   *   1. THE 1px CLAMP. A zero-sized container becomes 1x1 rather than throwing — the fork's
   *      `allowInvalidContainer: true` branch (sigma.ts:1988-2002), which this app pinned on.
   *      A React panel measures 0x0 for exactly one commit on
   *      mount; throwing there would be a crash on every mount.
   *   2. THE EARLY RETURN on unchanged dimensions (sigma.ts:2005) — resize runs at the top of
   *      every frame, so the common case must be two integer reads and a compare.
   *   3. `ctx.scale(dpr, dpr)` AFTER every canvas resize (sigma.ts:2018), guarded by
   *      `pixelRatio !== 1` exactly as the fork guards it. Setting a canvas's width/height RESETS
   *      its 2D transform, so the scale has to be re-applied every single time — this is the
   *      single easiest thing to lose in a port and it goes wrong only on HiDPI.
   *
   * ONE DELIBERATE DIVERGENCE: the early-return compares the PIXEL RATIO too. The fork's does not
   * (sigma.ts:2005 compares width/height only), which means that on the fork a monitor move that
   * changes DPR without changing CSS size re-reads `this.pixelRatio` and then returns before
   * re-sizing a single backing store — the canvases stay at the old DPR until something else
   * resizes them. Since we deliberately LISTEN for DPR changes, keeping that bug would make the
   * listener a no-op.
   */
  resize(force?: boolean): boolean {
    const previousWidth = this.width
    const previousHeight = this.height
    const previousRatio = this.pixelRatio

    this.width = this.host.offsetWidth
    this.height = this.host.offsetHeight
    this.pixelRatio = this.env.getPixelRatio()

    // (1) the allowInvalidContainer clamp.
    if (this.width === 0) this.width = 1
    if (this.height === 0) this.height = 1

    // (2) the early return.
    if (!force && previousWidth === this.width && previousHeight === this.height && previousRatio === this.pixelRatio) {
      return false
    }

    const backingWidth = this.width * this.pixelRatio
    const backingHeight = this.height * this.pixelRatio

    // CSS size for every layer, the mouse div included (:fp sigma.ts:2008-2013).
    for (const element of this.layers.values()) {
      element.style.width = `${this.width}px`
      element.style.height = `${this.height}px`
    }

    // Backing store + (3) the re-applied scale, for the 2D layers (:fp sigma.ts:2016-2021).
    // NOTE the fork writes the width/height ATTRIBUTES with a "px" suffix — harmless (HTML's
    // integer parsing stops at the first non-digit) but meaningless on a content attribute that
    // is a bare integer. Written bare here; identical result.
    for (const [id, context] of this.canvasContexts) {
      const element = this.layers.get(id)!
      element.setAttribute('width', String(backingWidth))
      element.setAttribute('height', String(backingHeight))
      if (this.pixelRatio !== 1) context.scale(this.pixelRatio, this.pixelRatio)
    }

    // Backing store + viewport for the GL layers (:fp sigma.ts:2024-2031, minus the picking
    // texture teardown that has no successor).
    for (const [id, gl] of this.glContexts) {
      const element = this.layers.get(id)!
      element.setAttribute('width', String(backingWidth))
      element.setAttribute('height', String(backingHeight))
      gl.viewport?.(0, 0, backingWidth, backingHeight)
    }

    // :fp sigma.ts:2036 — the app's flex surface and pick cache listen for this.
    this.emit('resize')
    return true
  }

  // -------------------------------------------------------------------------------------------
  // The view frame
  // -------------------------------------------------------------------------------------------

  /**
   * Pin the frame the next render projects through — the atomic replacement for sigma's
   * `setCustomBBox` (sigma.ts:2337-2344). ATOMIC in the sense that matters: the fork's version
   * called `scheduleRender()`, so between the call and the next refresh `getGraphDimensions()`
   * already answered with the NEW box while the buffers still held positions normalised against
   * the OLD one (the app documented that torn window at GraphView.tsx:573-579). Here the box
   * is only ever consumed by the next `render()`, and the pipeline writes RAW WORLD positions so
   * there is no second copy of the normalisation to fall out of step with.
   *
   * The box is stored BY REFERENCE, as sigma stored it. Callers swap boxes; they must not mutate
   * one they have handed over.
   */
  setViewFrame(bbox: BBoxLike): void {
    this.bbox = bbox
  }

  /**
   * The live frame: the pinned bbox, the camera's CURRENT state, the measured dimensions and the
   * padding. `null` until a bbox has been pinned.
   *
   * RETURNS A REUSED OBJECT — the renderer mutates it in place every frame to stay zero-alloc.
   * Read it, copy what you need; never retain it across a frame boundary.
   */
  getViewFrame(): ViewFrame | null {
    if (!this.bbox) return null
    const frame = this.frame
    frame.bbox = this.bbox
    frame.camera.x = this.camera.x
    frame.camera.y = this.camera.y
    frame.camera.ratio = this.camera.ratio
    frame.camera.angle = this.camera.angle
    frame.dimensions.width = this.width
    frame.dimensions.height = this.height
    frame.padding = this.padding
    return frame
  }

  // -------------------------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------------------------

  /**
   * ONE synchronous picture (:fp sigma.ts:1258-1337 render(), minus everything scheduled).
   *
   * Dropped from the fork's version with no successor: the `cancelAnimationFrame` of a scheduled
   * render (we schedule nothing), the picking-texture reset, the `moving` heuristic feeding
   * `hideEdgesOnMove`/`hideLabelsOnMove` (both pinned false), and `beforeRender`/`afterRender`
   * (nothing listened).
   */
  render(): void {
    if (this.killed) return
    this.assembleFrame(null, null)
    this.paint()
  }

  /**
   * The Voronoi underlay painter (docs/render-voronoi.md). The renderer owns
   * the layer and its lifecycle; the APP owns the content — GraphView installs
   * a closure that projects the current display attrs and picks community
   * colours, because that state lives outside the façade (same reasoning as
   * the PickCache callbacks above). Null disables the layer; the canvas is
   * cleared either way every paint.
   */
  setVoronoiPainter(painter: ((ctx: CanvasRenderingContext2D, width: number, height: number) => void) | null): void {
    this.voronoiPainter = painter
  }

  /**
   * THE ONE NODE PASS + THE ONE EDGE PASS of a frame (displayPipeline.fillFrame), split out of
   * `render()` so the app's frame can run it BEFORE it pins this frame's bbox and decide whether to
   * run it at all.
   *
   * Returns the raw world extent of what it just placed (the frame's grow-only pin consumes it), or
   * null when there is nothing to assemble. `dense`/`slotOf` are the kernel position source (see
   * FillFrameSources); null/null means "the positions are already on the attribute objects", which
   * is what `render()` — the out-of-frame caller — uses.
   *
   * SPLIT ORDERING, and why it is safe: the buffers hold RAW WORLD positions, so nothing this pass
   * writes depends on the bbox, the camera or the viewport. Only the matrix does, and the matrix is
   * built in `paint()`. That is the same property that killed the torn-transform window.
   */
  assembleFrame(dense: Float32Array | null, slotOf: Int32Array | null): FrameExtent | null {
    if (this.killed || this.graph.order === 0) return null
    this.pipeline.fillFrame({
      graph: this.graph,
      style: this.options.style,
      discs: this.discs,
      body: this.body,
      head: this.head,
      dense,
      slotOf,
    })
    this.assembled = true
    return this.pipeline.extent
  }

  /**
   * DRAW what `assembleFrame` placed: the three instanced draws plus the three overlay passes. The
   * resize check and both clears live here, at the same point in the sequence `render()` always had
   * them (the fill is position work and reads no dimension).
   *
   * A caller that has never assembled gets one for free rather than an empty picture — a paint
   * before any assembly would upload zero instances, which is a silent blank frame.
   */
  paint(): void {
    if (this.killed) return
    this.resize()

    // GL clears first, and unconditionally: an emptied graph must clear to background, not keep
    // the last picture (:fp sigma.ts:1278 clear() runs BEFORE the `!graph.order` bail at :1284).
    for (const gl of this.glContexts.values()) gl.clear?.(gl.COLOR_BUFFER_BIT!)

    const frame = this.getViewFrame()
    const overlayCtx = this.canvasContexts.get('overlay')!
    const edgeLabelCtx = this.canvasContexts.get('edgeLabels')!
    const voronoiCtx = this.canvasContexts.get('voronoi')!

    if (!frame || this.graph.order === 0) {
      // The canvases own their clears inside the passes, so an early return has to do it here.
      overlayCtx.clearRect(0, 0, this.width, this.height)
      edgeLabelCtx.clearRect(0, 0, this.width, this.height)
      voronoiCtx.clearRect(0, 0, this.width, this.height)
      return
    }

    if (!this.assembled) this.assembleFrame(null, null)

    // VORONOI UNDERLAY: cleared + repainted every frame while a painter is set. The painter sees
    // the frame's already-projected geometry through the app's closure; the layer sits under both
    // GL canvases in DOM order, so draw order here is irrelevant to z.
    voronoiCtx.clearRect(0, 0, this.width, this.height)
    if (this.voronoiPainter) {
      this.voronoiPainter(voronoiCtx, this.width, this.height)
    }

    const params = getRenderParams(frame, this.pixelRatio)

    // EDGES CONTEXT: body then head — the fork's compound edge program draws the rectangle first
    // and the arrow head over it (EdgeArrowProgram = createEdgeCompoundProgram([EdgeClamped,
    // EdgeArrowHead])). `unbind()` after each draw is not optional on a SHARED context: see
    // GlProgram.unbind's note.
    this.body.render(params)
    this.body.unbind()
    this.head.render(params)
    this.head.unbind()

    // NODES CONTEXT: its own canvas, so its z is DOM order, not draw order.
    this.discs.render(params)
    this.discs.unbind()

    this.paintOverlays(frame)
  }

  /**
   * The cheap path: repaint the 2D overlays only, leaving every GL buffer and the display cache
   * exactly as the last full render left them. The fork's equivalent is its scheduled hover frame
   * (renderHighlightedNodes + renderEdgeLabels, sigma.ts:1241-1248); the app's frame calls this
   * when a hover change is the only dirty work of a tick.
   *
   * WHY IT ALSO REPAINTS THE LABELS, where the fork's did not: the owned stack merges the fork's
   * `labels` and `hovers` canvases into one `canvas-overlay` (plan 1b), and the hover cannot be
   * repainted without clearing the labels under it. Cheap regardless — the label budget is tens of
   * items and the display cache already holds every value the pass needs.
   */
  renderHighlightsOnly(): void {
    if (this.killed) return
    const frame = this.getViewFrame()
    if (!frame) return
    this.paintOverlays(frame)
  }

  /**
   * Labels → edge labels → hover, the fork's order (sigma.ts:1332-1334). The label pass clears
   * the overlay canvas, the edge-label pass clears its own, the hover pass composites.
   *
   * BOTH LABEL PASSES RUN OFF THE ASSEMBLY'S CANDIDATE LISTS (see OverlayCandidates), so a frame
   * paints a few dozen labels without walking 15k nodes and 43k edges to find them. Re-run alone by
   * `renderHighlightsOnly()`, where the lists and the cache are the same frozen pair the last
   * assembly left — which is exactly what makes that path legal in the first place.
   *
   * THE EDGE-LABEL CANDIDATE SET, and why it is pixel-identical to the pass's own selection:
   *   * `showAllEdgeLabels()` false — the painter draws NOTHING but the hovered edge
   *     (draw.ts:125 `if (!alwaysShow && edgeData.key !== hoveredEdgeId) return`), so the hovered
   *     edge's own position is the whole candidate set. The pass still applies its `forced ||
   *     hover-adjacent` and hidden-endpoint gates to it.
   *   * `showAllEdgeLabels()` true — the candidates are the assembly's `forceLabel` edges. The
   *     pass's other selection clause (an extremity is the hovered NODE) can only ADD edges that
   *     are not forced, and in this app `forceLabel === Boolean(label)` at every writer that ever
   *     touches an edge (GraphView's bundle build, drillTransition.applyEdgeFrame,
   *     bandFrame.applyBandEdgeFrame), so every edge it could add has an empty label and
   *     `drawEdgeLabel` returns on it immediately (draw.ts:126). It cannot paint a pixel, which is
   *     the same argument the pass's header uses to drop the fork's clauses (b) and (c).
   */
  private paintOverlays(frame: ViewFrame): void {
    const overlayCtx = this.canvasContexts.get('overlay')!
    const edgeLabelCtx = this.canvasContexts.get('edgeLabels')!
    const cache = this.pipeline.nodeCache
    const nodeCount = this.pipeline.nodeCount
    const hoveredIndex = this.hoveredNode === null ? -1 : this.graph.nodeIndexOf(this.hoveredNode)

    renderLabelPass(overlayCtx, {
      frame,
      cache,
      nodeCount,
      draw: this.options.drawLabel,
      candidates: this.pipeline.labelCandidates,
      candidateCount: this.pipeline.labelCandidateCount,
    })
    const showAllEdgeLabels = this.options.showAllEdgeLabels ? this.options.showAllEdgeLabels() : true
    let edgeCandidates = this.pipeline.edgeLabelCandidates
    let edgeCandidateCount = this.pipeline.edgeLabelCandidateCount
    if (!showAllEdgeLabels) {
      const hovered = this.hoveredEdge === null ? -1 : this.graph.edgeIndexOf(this.hoveredEdge)
      this.hoveredEdgeCandidate[0] = hovered
      edgeCandidates = this.hoveredEdgeCandidate
      edgeCandidateCount = hovered >= 0 ? 1 : 0
    }
    renderEdgeLabelPass(edgeLabelCtx, {
      frame,
      cache,
      nodeCount,
      graph: this.graph,
      hoveredNodeIndex: hoveredIndex,
      draw: this.options.drawEdgeLabel,
      candidates: edgeCandidates,
      candidateCount: edgeCandidateCount,
    })
    renderHoverPass(overlayCtx, { frame, cache, nodeCount, hoveredIndex, draw: this.options.drawHover })
  }

  // -------------------------------------------------------------------------------------------
  // Accessors
  // -------------------------------------------------------------------------------------------

  getCamera(): Camera {
    return this.camera
  }

  getContainer(): RendererHost {
    return this.host
  }

  getDimensions(): DimensionsLike {
    return { width: this.width, height: this.height }
  }

  getPixelRatio(): number {
    return this.pixelRatio
  }

  getStagePadding(): number {
    return this.padding
  }

  getGraph(): RendererGraph {
    return this.graph
  }

  /** The display cache (returned by reference — zero-alloc) and its LIVE filled node count. The
   *  hot-path mirror/adopt path reads these post-repaint: the P0 identity (surface order ≡ cache
   *  node order) is what makes `positions`/`pickSizes` directly aliasable into the pick mirror
   *  (GraphView adopts it) instead of a per-frame Map-lookup fill + `sizeOf` sweep. */
  getNodeCache(): NodeDisplayCache {
    return this.pipeline.nodeCache
  }

  getNodeCount(): number {
    return this.pipeline.nodeCount
  }

  /** :fp sigma.ts:1798-1821 setGraph — swap the graph and drop hover state the new graph cannot
   *  honour. The fork's handler unbinding/rebinding has no successor (GraphStore emits nothing,
   *  graphStore.ts:281-294), and the fork's trailing `refresh()` is dropped on purpose: this
   *  renderer never paints on its own, so the app's next frame paints the swap. */
  setGraph(graph: RendererGraph): void {
    if (graph === this.graph) return
    if (this.hoveredNode && !graph.hasNode(this.hoveredNode)) this.hoveredNode = null
    if (this.hoveredEdge && !graph.hasEdge(this.hoveredEdge)) this.hoveredEdge = null
    this.graph = graph
    // Everything the pipeline holds describes the OLD graph — the display cache, and now the two
    // candidate lists (node-order indices and CSR positions, both meaningless against a different
    // graph). Dropping the flag makes the next `paint()` assemble first rather than paint a picture
    // through the previous graph's indices. In practice the app's swap effect renders immediately
    // after this call, so the flag is belt and braces; it costs one boolean.
    this.assembled = false
  }

  /** The element BOTH captors mount on — the fork hands `elements.mouse` to each (sigma.ts:238,
   *  :240), which is what makes their `e.target === container` rules and their coordinate maths
   *  agree. */
  getMouseLayer(): LayerElementLike {
    return this.layers.get('mouse')!
  }

  /** Introspection for tests and for the app's DPR/QA checks. */
  getLayer(id: LayerId): LayerElementLike | undefined {
    return this.layers.get(id)
  }

  /** The captor port, backed by the owned Camera and viewTransform. Replaces the E3 port literal
   *  that delegated into sigma's own methods (GraphView.tsx:1645-1650). */
  getCaptorPort(): RendererCaptorPort {
    return {
      getCamera: () => this.camera,
      viewportToFramedGraph: (point, override) => {
        const frame = this.getViewFrame()
        if (!frame) return { x: 0, y: 0 }
        // The fork's override lets a caller substitute a camera state or viewport dimensions
        // (sigma.ts:2247-2258); the drag path uses it to freeze a frame.
        if (!override) return viewportToFramedGraph(point, frame)
        return viewportToFramedGraph(point, {
          bbox: frame.bbox,
          camera: override.cameraState ?? frame.camera,
          dimensions: override.viewportDimensions ?? frame.dimensions,
          padding: frame.padding,
        })
      },
      getViewportZoomedState: (target, newRatio) => {
        const frame = this.getViewFrame()
        if (!frame) return this.camera.getState()
        return getViewportZoomedState(target, newRatio, frame)
      },
      getDimensions: () => this.getDimensions(),
      getStagePadding: () => this.padding,
    }
  }

  // -------------------------------------------------------------------------------------------
  // Hover state — written by the app's dispatcher listeners (this is what kills the E3 bridge)
  // -------------------------------------------------------------------------------------------

  getHoveredNode(): string | null {
    return this.hoveredNode
  }

  setHoveredNode(node: string | null): void {
    this.hoveredNode = node
  }

  getHoveredEdge(): string | null {
    return this.hoveredEdge
  }

  setHoveredEdge(edge: string | null): void {
    this.hoveredEdge = edge
  }

  // -------------------------------------------------------------------------------------------
  // Teardown
  // -------------------------------------------------------------------------------------------

  /**
   * Release everything: observers, GL programs and contexts, the camera's rAF registration, the
   * layer elements and our own listeners. IDEMPOTENT, and a killed renderer's `render()` is inert
   * — React StrictMode double-mounts every effect, so construct→kill→construct has to leave no
   * observer, no live tween and no orphan canvas behind. (:fp sigma.ts:1734-1752 killLayer for the
   * lose-context + element removal.)
   */
  kill(): void {
    if (this.killed) return
    this.killed = true

    for (const dispose of this.disposers) dispose()
    this.disposers.length = 0

    this.body.kill()
    this.head.kill()
    this.discs.kill()

    for (const gl of this.glContexts.values()) {
      // :fp sigma.ts:1740-1741 — the only way to hand a WebGL context back before GC.
      const lose = gl.getExtension?.('WEBGL_lose_context') as { loseContext?: () => void } | null
      lose?.loseContext?.()
    }
    this.glContexts.clear()
    this.canvasContexts.clear()

    for (const element of this.layers.values()) element.remove()
    this.layers.clear()

    this.camera.kill()
    this.removeAllListeners()
  }

  isKilled(): boolean {
    return this.killed
  }
}
