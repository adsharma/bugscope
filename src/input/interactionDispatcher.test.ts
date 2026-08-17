// Parity harness for the E3 interaction dispatcher — port of sigma.ts bindEventHandlers
// (~401-561): node>edge>stage precedence, the hover state machine, moveBody relay, and the
// sigmaDefaultPrevented ordering. Driven by emitting on a real MouseCaptor used as an event pump.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { InteractionDispatcher } from './interactionDispatcher.ts'
import type { DispatcherEvents } from './interactionDispatcher.ts'
import type { SigmaNodeEventPayload, SigmaEdgeEventPayload } from './interactionDispatcher.ts'
import { MouseCaptor } from './mouseCaptor.ts'
import { TouchCaptor } from './touchCaptor.ts'
import { getMouseCoords } from './captorUtils.ts'
import type { CaptorPort, CameraLike } from './mouseCaptor.ts'
import type { MouseCoordsLike, TouchCoordsLike } from './captorUtils.ts'

type AnyListener = (...args: unknown[]) => void
let mouseCaptor: MouseCaptor
let dispatcher: InteractionDispatcher
let spies: Record<string, ReturnType<typeof vi.fn>>
let container: { getBoundingClientRect: () => { left: number; top: number }; addEventListener: (t: string, l: AnyListener) => void; removeEventListener: (t: string, l: AnyListener) => void }
let camera: CameraLike & { state: { x: number; y: number; ratio: number; angle: number } }

// pick double: returns a node at (10,10), an edge at (10,20), else misses.
const pickCache = {
  nodeAt: vi.fn<(x: number, y: number) => string | null>((x, y) => (Math.abs(x - 10) < 5 && Math.abs(y - 10) < 5 ? 'n1' : null)),
  edgeAt: vi.fn<(x: number, y: number) => string | null>((x, y) => (Math.abs(x - 10) < 5 && Math.abs(y - 20) < 5 ? 'e1' : null)),
  precompute: vi.fn(),
  bump: vi.fn(),
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} })
  container = {
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  camera = { state: { x: 0, y: 0, ratio: 1, angle: 0 }, getState: () => camera.state, setState: () => {}, animate: () => {}, getBoundedRatio: (r) => r, getPreviousState: () => null }
  const port: CaptorPort = {
    getCamera: () => camera,
    viewportToFramedGraph: (p) => ({ x: p.x, y: p.y }),
    getViewportZoomedState: (_pos, ratio) => ({ x: 0, y: 0, ratio, angle: 0 }),
    getDimensions: () => ({ width: 800, height: 600 }),
    getStagePadding: () => 30,
  }
  mouseCaptor = new MouseCaptor(container, port)
  spies = {} as Record<string, ReturnType<typeof vi.fn>>
  for (const name of [
    'clickNode', 'clickEdge', 'clickStage',
    'enterNode', 'leaveNode', 'enterEdge', 'leaveEdge', 'enterStage', 'leaveStage',
    'moveBody',
  ]) {
    spies[name] = vi.fn()
  }
  dispatcher = new InteractionDispatcher(mouseCaptor, pickCache as never, () => {})
  for (const [name, spy] of Object.entries(spies)) dispatcher.on(name as keyof DispatcherEvents, spy as never)
})

afterEach(() => {
  dispatcher.kill()
  mouseCaptor.kill()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function coords(x: number, y: number, raw = {}): MouseCoordsLike {
  return getMouseCoords({ clientX: x, clientY: y, ...raw } as unknown as MouseEvent, container)
}
function emitMove(x: number, y: number) {
  mouseCaptor.emit('mousemove', coords(x, y))
}
function emitClick(x: number, y: number) {
  mouseCaptor.emit('click', coords(x, y))
}

describe('InteractionDispatcher — node>edge>stage precedence (sigma.ts:506-524)', () => {
  it('a click on a node reports clickNode', () => {
    emitClick(10, 10)
    expect(spies.clickNode).toHaveBeenCalledTimes(1)
    expect((spies.clickNode.mock.calls[0][0] as SigmaNodeEventPayload).node).toBe('n1')
    expect(spies.clickEdge).not.toHaveBeenCalled()
    expect(spies.clickStage).not.toHaveBeenCalled()
  })

  it('a click on an edge (not over a node) reports clickEdge', () => {
    emitClick(10, 20)
    expect(spies.clickEdge).toHaveBeenCalledTimes(1)
    expect((spies.clickEdge.mock.calls[0][0] as SigmaEdgeEventPayload).edge).toBe('e1')
    expect(spies.clickNode).not.toHaveBeenCalled()
    expect(spies.clickStage).not.toHaveBeenCalled()
  })

  it('a miss reports clickStage', () => {
    emitClick(50, 50)
    expect(spies.clickStage).toHaveBeenCalledTimes(1)
    expect(spies.clickNode).not.toHaveBeenCalled()
    expect(spies.clickEdge).not.toHaveBeenCalled()
  })
})

describe('InteractionDispatcher — hover state machine (sigma.ts:419-447)', () => {
  it('entering a node emits enterNode and sets hoveredNode', () => {
    emitMove(10, 10)
    expect(spies.enterNode).toHaveBeenCalledTimes(1)
    expect(dispatcher.hoveredNode).toBe('n1')
  })

  it('hovering the same node again does not re-emit enterNode', () => {
    emitMove(10, 10)
    emitMove(11, 11)
    expect(spies.enterNode).toHaveBeenCalledTimes(1)
  })

  it('moving off the node emits leaveNode and clears hoveredNode', () => {
    emitMove(10, 10)
    emitMove(50, 50)
    expect(spies.leaveNode).toHaveBeenCalledTimes(1)
    expect(dispatcher.hoveredNode).toBeNull()
  })

  it('a direct node-to-node hop emits leaveNode then enterNode (sigma.ts:424-429)', () => {
    // Force n1 -> n2: make nodeAt return n1 at (10,10) then n2 at (11,11)
    pickCache.nodeAt.mockReset()
    pickCache.nodeAt.mockImplementation((x: number) => (x < 10.5 ? 'n1' : 'n2'))
    emitMove(10, 10) // hover n1
    emitMove(11, 11) // hover n2 directly
    expect(spies.leaveNode).toHaveBeenCalledTimes(1)
    expect((spies.leaveNode.mock.calls[0][0] as SigmaNodeEventPayload).node).toBe('n1')
    expect(spies.enterNode).toHaveBeenCalledTimes(2)
    expect((spies.enterNode.mock.calls[1][0] as SigmaNodeEventPayload).node).toBe('n2')
  })

  it('edge is suppressed while a node is hovered, and republishes once the node leaves (sigma.ts:441)', () => {
    emitMove(10, 10) // on node
    expect(spies.enterEdge).not.toHaveBeenCalled()
    expect(dispatcher.hoveredNode).toBe('n1')
    // Move to an edge-only position -> the node-leave branch returns that frame (like the fork),
    // so the edge only republishes on the FOLLOWING move.
    pickCache.nodeAt.mockImplementation(() => null)
    emitMove(10, 20) // leaveNode this frame
    expect(spies.leaveNode).toHaveBeenCalledTimes(1)
    expect(spies.enterEdge).not.toHaveBeenCalled()
    emitMove(10, 20) // next frame: edge takes over
    expect(spies.enterEdge).toHaveBeenCalledTimes(1)
    expect((spies.enterEdge.mock.calls[0][0] as SigmaEdgeEventPayload).edge).toBe('e1')
    expect(dispatcher.hoveredEdge).toBe('e1')
  })

  it('entering an edge emits enterEdge; leaving it emits leaveEdge', () => {
    emitMove(10, 20)
    expect(spies.enterEdge).toHaveBeenCalledTimes(1)
    emitMove(50, 50)
    expect(spies.leaveEdge).toHaveBeenCalledTimes(1)
  })
})

describe('InteractionDispatcher — stage enter/leave + moveBody', () => {
  it('enterStage on mouseenter, leaveStage + leaveNode + leaveEdge on mouseleave (sigma.ts:462-503)', () => {
    mouseCaptor.emit('mouseenter', coords(0, 0))
    expect(spies.enterStage).toHaveBeenCalledTimes(1)

    dispatcher.hoveredNode = 'n1'
    dispatcher.hoveredEdge = 'e1'
    mouseCaptor.emit('mouseleave', coords(0, 0))
    expect(spies.leaveNode).toHaveBeenCalledTimes(1)
    expect(spies.leaveEdge).toHaveBeenCalledTimes(1)
    expect(spies.leaveStage).toHaveBeenCalled()
  })

  it('moveBody relays every body move (sigma.ts:450-460, the mousemovebody gate)', () => {
    mouseCaptor.emit('mousemovebody', coords(10, 20))
    expect(spies.moveBody).toHaveBeenCalledTimes(1)
    // even off-node positions relay
    mouseCaptor.emit('mousemovebody', coords(500, 500))
    expect(spies.moveBody).toHaveBeenCalledTimes(2)
  })
})

describe('InteractionDispatcher — touch wiring (sigma.ts:545-551)', () => {
  let touchCaptor: TouchCaptor
  let tdispatcher: InteractionDispatcher
  let tspies: Record<string, ReturnType<typeof vi.fn>>

  beforeEach(() => {
    // Earlier hover tests permanently re-mock pickCache.nodeAt; restore the canonical hit shape.
    pickCache.nodeAt.mockImplementation((x: number, y: number) => (Math.abs(x - 10) < 5 && Math.abs(y - 10) < 5 ? 'n1' : null))
    pickCache.edgeAt.mockImplementation((x: number, y: number) => (Math.abs(x - 10) < 5 && Math.abs(y - 20) < 5 ? 'e1' : null))
    const port: CaptorPort = {
      getCamera: () => camera,
      viewportToFramedGraph: (p) => ({ x: p.x, y: p.y }),
      getViewportZoomedState: (_pos, ratio) => ({ x: 0, y: 0, ratio, angle: 0 }),
      getDimensions: () => ({ width: 800, height: 600 }),
      getStagePadding: () => 30,
    }
    touchCaptor = new TouchCaptor(container, port)
    tdispatcher = new InteractionDispatcher(mouseCaptor, pickCache as never, () => {}, touchCaptor)
    tspies = {}
    for (const name of ['clickNode', 'enterNode', 'moveBody']) tspies[name] = vi.fn()
    for (const [name, spy] of Object.entries(tspies)) tdispatcher.on(name as keyof DispatcherEvents, spy as never)
  })

  it('a tap maps to the click interaction (tap -> clickNode over a node)', () => {
    touchCaptor.emit('tap', getMouseCoords({ clientX: 10, clientY: 10 } as unknown as MouseEvent, container) as unknown as TouchCoordsLike)
    expect(tspies.clickNode).toHaveBeenCalledTimes(1)
  })

  it('touchmove drives the hover machine (touchmove -> handleMove)', () => {
    touchCaptor.emit('touchmove', getMouseCoords({ clientX: 10, clientY: 10 } as unknown as MouseEvent, container) as unknown as TouchCoordsLike)
    expect(tspies.enterNode).toHaveBeenCalledTimes(1)
  })
})

describe('sigmaDefaultPrevented ordering (Part 2)', () => {
  it('hover emits BEFORE the flag check; a prevented hover stops the camera pan (mouse.ts:246-255)', () => {
    const panSpy = vi.spyOn(camera, 'setState')
    // Force every pointer position onto a node so the dispatcher emits a hover for the move.
    pickCache.nodeAt.mockReset()
    pickCache.nodeAt.mockImplementation(() => 'n1')
    // A hover listener that prevents sigma default.
    dispatcher.on('enterNode', (p: SigmaNodeEventPayload) => p.event.preventSigmaDefault())

    const target = container as unknown as EventTarget
    const src = (x: number): Partial<MouseEvent> => ({ button: 0, clientX: x, clientY: x, target, composedPath: () => [target], preventDefault: vi.fn(), stopPropagation: vi.fn() })
    // Arm the drag with a container mousedown.
    mouseCaptor.handleDown(src(100) as MouseEvent)
    // A dragging mousemove over the (now-surely-)hovered node.
    mouseCaptor.handleMove(src(110) as MouseEvent)
    // Hover must have emitted first ...
    expect(spies.enterNode).toHaveBeenCalledTimes(1)
    expect((spies.enterNode.mock.calls[0][0] as SigmaNodeEventPayload).event.sigmaDefaultPrevented).toBe(true)
    // ... and because it was prevented, the pan (setState) must NOT have run.
    expect(panSpy).not.toHaveBeenCalled()
  })
})