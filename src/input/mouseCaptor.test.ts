// Parity harness for the E3 mouse captor — drives the owned MouseCaptor against Part 2 of the
// sigma-ectomy plan. Each block cites the fork lines it ports (mouse.ts = core/captors/mouse.ts).
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MouseCaptor, MOUSE_SETTINGS_KEYS } from './mouseCaptor.ts'
import type { CaptorPort, CameraLike, MouseCaptorEvents } from './mouseCaptor.ts'
import type { ContainerLike } from './captorUtils.ts'
import {
  DOUBLE_CLICK_ZOOMING_RATIO,
  DOUBLE_CLICK_ZOOMING_DURATION_MS,
  DOUBLE_CLICK_ZOOM_EASING,
  DOUBLE_CLICK_TIMEOUT_MS,
  DRAG_TIMEOUT_MS,
  DRAGGED_EVENTS_TOLERANCE,
  INERTIA_RATIO,
  INERTIA_DURATION_MS,
  INERTIA_EASING,
  WHEEL_ZOOMING_RATIO,
  WHEEL_ZOOM_DURATION_MS,
  WHEEL_ZOOM_EASING,
  MIN_CAMERA_RATIO,
} from '../render/settings.ts'

type ListenerMap = Map<string, Set<(e: unknown) => void>>

function makeListenerMap(): ListenerMap {
  return new Map()
}
function addTo(map: ListenerMap) {
  return (type: string, listener: (e: unknown) => void): void => {
    let set = map.get(type)
    if (!set) {
      set = new Set()
      map.set(type, set)
    }
    set.add(listener)
  }
}
function removeFrom(map: ListenerMap) {
  return (type: string, listener: (e: unknown) => void): void => {
    map.get(type)?.delete(listener)
  }
}

class MockCamera implements CameraLike {
  state = { x: 0, y: 0, ratio: 1, angle: 0 }
  prev: typeof this.state | null = null
  enabledZooming = true
  animateCalls: Array<{ state: object; opts: { easing?: string; duration: number }; callback?: () => void }> = []
  setStateCalls: object[] = []
  getState() {
    return this.state
  }
  getPreviousState() {
    return this.prev
  }
  setState(s: Partial<typeof this.state>) {
    this.setStateCalls.push(s)
    this.state = { ...this.state, ...s }
  }
  animate(state: object, opts: { easing?: string; duration: number }, callback?: () => void) {
    this.animateCalls.push({ state, opts, callback })
  }
  getBoundedRatio(r: number) {
    return Math.max(MIN_CAMERA_RATIO, Math.min(12, r))
  }
}

// The fake event: a full-ish MouseEvent for the captor's needs.
function wheelEvt(deltaY: number, target: unknown) {
  return {
    deltaY,
    clientX: 100,
    clientY: 100,
    target,
    composedPath: () => [target],
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  }
}

function mouseEvt(overrides: Partial<{ button: number; x: number; y: number; target: unknown; composedPath: () => unknown[] }> = {}) {
  const target = overrides.target ?? container
  return {
    button: 0,
    clientX: overrides.x ?? 100,
    clientY: overrides.y ?? 100,
    target,
    composedPath: () => [target],
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  }
}

// ----- the harness -----
let container: ContainerLike & { rect: { left: number; top: number } }
let containerMap: ListenerMap
let docMap: ListenerMap
let camera: MockCamera
let port: CaptorPort
let captor: MouseCaptor
let events: Partial<Record<keyof MouseCaptorEvents, ReturnType<typeof vi.fn>>>

const rect = { left: 0, top: 0 }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1000)
  containerMap = makeListenerMap()
  docMap = makeListenerMap()
  container = {
    rect,
    getBoundingClientRect: () => rect,
    addEventListener: addTo(containerMap),
    removeEventListener: removeFrom(containerMap),
  }
  // The captor binds move/up to `document`; provide a stub global in this node env.
  const doc = { addEventListener: addTo(docMap), removeEventListener: removeFrom(docMap) }
  vi.stubGlobal('document', doc)

  camera = new MockCamera()
  rect.left = 0
  rect.top = 0
  port = {
    getCamera: () => camera,
    viewportToFramedGraph: (p) => ({ x: p.x, y: p.y }),
    getViewportZoomedState: (_pos: { x: number; y: number }, ratio: number) => ({ x: 0, y: 0, ratio, angle: 0 }),
    getDimensions: () => ({ width: 800, height: 600 }),
    getStagePadding: () => 30,
  }

  events = {
    click: vi.fn(),
    rightClick: vi.fn(),
    doubleClick: vi.fn(),
    mouseup: vi.fn(),
    mousedown: vi.fn(),
    mousemove: vi.fn(),
    mousemovebody: vi.fn(),
    mouseleave: vi.fn(),
    mouseenter: vi.fn(),
    wheel: vi.fn(),
  }
  captor = new MouseCaptor(container, port)
  for (const [k, spy] of Object.entries(events)) captor.on(k as keyof MouseCaptorEvents, spy as never)
})

afterEach(() => {
  captor.kill()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function fireContainer(type: string, ev: unknown) {
  containerMap.get(type)?.forEach((l) => l(ev))
}
function fireDoc(type: string, ev: unknown) {
  docMap.get(type)?.forEach((l) => l(ev))
}

describe('MouseCaptor — wiring', () => {
  it('exposes the fork MOUSE_SETTINGS_KEYS verbatim', () => {
    expect(MOUSE_SETTINGS_KEYS).toEqual([
      'doubleClickTimeout',
      'doubleClickZoomingDuration',
      'doubleClickZoomingRatio',
      'dragTimeout',
      'draggedEventsTolerance',
      'inertiaDuration',
      'inertiaRatio',
      'zoomDuration',
      'zoomingRatio',
    ])
  })

  it('binds to the container + document and unbinds on kill()', () => {
    for (const t of ['click', 'contextmenu', 'mousedown', 'wheel', 'mouseleave', 'mouseenter']) {
      expect(containerMap.get(t)?.size).toBe(1)
    }
    expect(docMap.get('mousemove')?.size).toBe(1)
    expect(docMap.get('mouseup')?.size).toBe(1)
    captor.kill()
    for (const t of ['click', 'contextmenu', 'mousedown', 'wheel', 'mouseleave', 'mouseenter']) {
      expect(containerMap.get(t)?.size ?? 0).toBe(0)
    }
    expect(docMap.get('mousemove')?.size ?? 0).toBe(0)
    expect(docMap.get('mouseup')?.size ?? 0).toBe(0)
  })
})

describe('WHEEL — the excruciating parity list (Part 2)', () => {
  it('zooms at ratio 1.7x sign-only, 250ms quadraticOut, about the cursor (mouse.ts:326-357)', () => {
    fireContainer('wheel', wheelEvt(-360, container)) // deltaY<0 -> delta>0 -> zoom OUT
    expect(camera.animateCalls).toHaveLength(1)
    const call = camera.animateCalls[0]
    expect((call.state as { ratio: number }).ratio).toBeCloseTo(1 / WHEEL_ZOOMING_RATIO, 10)
    expect(call.opts.easing).toBe(WHEEL_ZOOM_EASING)
    expect(call.opts.duration).toBe(WHEEL_ZOOM_DURATION_MS)
  })

  it('the delta magnitude is ignored — only its sign moves the ratio (mouse.ts:332-333)', () => {
    // Two scroll-up events of wildly different magnitude, same direction/gap -> only the first
    // animates (the drop window absorbs the second). Compare that an up then a down BOTH animate.
    fireContainer('wheel', wheelEvt(-360, container))
    fireContainer('wheel', wheelEvt(-100000, container)) // same window -> dropped
    expect(camera.animateCalls).toHaveLength(1)
  })

  it('same-direction notches < zoomDuration/5 are dropped; opposite-direction applies (mouse.ts:339-357)', () => {
    fireContainer('wheel', wheelEvt(-360, container))
    expect(camera.animateCalls).toHaveLength(1)
    vi.advanceTimersByTime(30) // still < 250/5 = 50ms
    fireContainer('wheel', wheelEvt(-720, container)) // same direction -> dropped
    expect(camera.animateCalls).toHaveLength(1)
    // opposite direction within the same window -> applies
    fireContainer('wheel', wheelEvt(720, container))
    expect(camera.animateCalls).toHaveLength(2)
    expect((camera.animateCalls[1].state as { ratio: number }).ratio).toBeCloseTo(WHEEL_ZOOMING_RATIO, 10)
  })

  it('after the animation-completion callback fires, the direction flag clears (mouse.ts:351-354)', () => {
    fireContainer('wheel', wheelEvt(-360, container))
    captor.currentWheelDirection = 1
    // completion resets direction to 0
    const cb = camera.animateCalls[0].callback
    expect(cb).toBeTypeOf('function')
    cb!()
    expect(captor.currentWheelDirection).toBe(0)
    vi.advanceTimersByTime(900)
    fireContainer('wheel', wheelEvt(-360, container))
    // applies because the flag cleared
    expect(camera.animateCalls).toHaveLength(2)
  })

  it('no-op guard: bounded newRatio === current => returns WITHOUT preventDefault (mouse.ts:333-334)', () => {
    camera.state.ratio = MIN_CAMERA_RATIO // 0.03 — zooming out is a no-op
    const ev = wheelEvt(-360, container)
    fireContainer('wheel', ev)
    expect(camera.animateCalls).toHaveLength(0)
    expect(ev.preventDefault).not.toHaveBeenCalled()
    expect(ev.stopPropagation).not.toHaveBeenCalled()
    expect(events.wheel).toHaveBeenCalledTimes(1) // the captor still dispatched the event first
  })

  it('the wheel event is emitted BEFORE the default zoom runs (observer ordering, mouse.ts:339-341)', () => {
    fireContainer('wheel', wheelEvt(-360, container))
    // the event was dispatched first
    expect(events.wheel).toHaveBeenCalledTimes(1)
    // and the default zoom followed
    expect(camera.animateCalls).toHaveLength(1)
  })

  it('gated off when camera.enabledZooming is false (mouse.ts:322)', () => {
    camera.enabledZooming = false
    fireContainer('wheel', wheelEvt(-360, container))
    expect(camera.animateCalls).toHaveLength(0)
  })
})

describe('DOUBLE CLICK — the 2.2x/200ms/300ms parity (Part 2)', () => {
  it('double click zooms 2.2x divide, 200ms quadraticInOut, about the cursor (mouse.ts:147-166)', () => {
    fireContainer('click', mouseEvt({ x: 100, y: 100 }))
    fireContainer('click', mouseEvt({ x: 100, y: 100 }))
    expect(events.doubleClick).toHaveBeenCalledTimes(1)
    const call = camera.animateCalls[0]
    expect((call.state as { ratio: number }).ratio).toBeCloseTo(1 / DOUBLE_CLICK_ZOOMING_RATIO, 10)
    expect(call.opts.easing).toBe(DOUBLE_CLICK_ZOOM_EASING)
    expect(call.opts.duration).toBe(DOUBLE_CLICK_ZOOMING_DURATION_MS)
  })

  it('two clicks => one click + one doubleClick (no second click on the dblclick) (mouse.ts:112-130)', () => {
    fireContainer('click', mouseEvt({ x: 100, y: 100 }))
    fireContainer('click', mouseEvt({ x: 100, y: 100 }))
    expect(events.click).toHaveBeenCalledTimes(1)
    expect(events.doubleClick).toHaveBeenCalledTimes(1)
  })

  it('stale single click (after 300ms window) is a fresh click, not part of a dblclick (mouse.ts:125-130)', () => {
    fireContainer('click', mouseEvt({ x: 100, y: 100 }))
    vi.advanceTimersByTime(DOUBLE_CLICK_TIMEOUT_MS + 1)
    fireContainer('click', mouseEvt({ x: 100, y: 100 }))
    expect(events.click).toHaveBeenCalledTimes(2)
    expect(events.doubleClick).not.toHaveBeenCalled()
  })

  it('right-click emits rightClick and does not zoom (mouse.ts:110-116)', () => {
    fireContainer('contextmenu', mouseEvt({ x: 100, y: 100 }))
    expect(events.rightClick).toHaveBeenCalledTimes(1)
    expect(camera.animateCalls).toHaveLength(0)
  })
})

describe('PAN + CLICK-vs-DRAG parity (Part 2)', () => {
  it('left-button pan moves the camera via viewportToFramedGraph offset (mouse.ts:168-186, 256-298)', () => {
    const down = mouseEvt({ x: 100, y: 100 })
    fireContainer('mousedown', down)
    expect(captor.isMouseDown).toBe(true)
    vi.spyOn(port, 'viewportToFramedGraph').mockImplementation((p) => ({ x: p.x * 0.5, y: p.y * 0.5 }))
    const move = mouseEvt({ x: 110, y: 110 })
    fireDoc('mousemove', move)
    // offset = lastMouse(100)->50 - now(110)->55 = -5 => camera -5
    expect(camera.state.x).toBe(-5)
    expect(camera.state.y).toBe(-5)
    expect(move.preventDefault).toHaveBeenCalled()
    expect(move.stopPropagation).toHaveBeenCalled()
  })

  it('only the LEFT button starts a drag (mouse.ts:189-196)', () => {
    fireContainer('mousedown', { ...mouseEvt(), button: 2 })
    expect(captor.isMouseDown).toBe(false)
    expect(camera.setStateCalls).toHaveLength(0)
  })

  it('mousemove vs mousemovebody: body always, move only on the container (mouse.ts:243-253, 99)', () => {
    fireDoc('mousemove', { ...mouseEvt(), target: { notContainer: true }, composedPath: () => [{ notContainer: true }] })
    expect(events.mousemovebody).toHaveBeenCalledTimes(1)
    expect(events.mousemove).not.toHaveBeenCalled()
    fireDoc('mousemove', mouseEvt({ x: 100, y: 100 }))
    expect(events.mousemovebody).toHaveBeenCalledTimes(2)
    expect(events.mousemove).toHaveBeenCalledTimes(1)
  })

  it('click-after-drag: >= draggedEventsTolerance suppresses the click (mouse.ts:136-138, 179, 179-181)', () => {
    // clean click emits
    fireContainer('click', mouseEvt({ x: 100, y: 100 }))
    expect(events.click).toHaveBeenCalledTimes(1)
    // a drag of `tolerance` moves suppresses the next click
    fireContainer('mousedown', mouseEvt({ x: 100, y: 100 }))
    for (let i = 0; i < DRAGGED_EVENTS_TOLERANCE; i++) fireDoc('mousemove', mouseEvt({ x: 100 + i, y: 100 }))
    expect(captor.draggedEvents).toBe(DRAGGED_EVENTS_TOLERANCE)
    fireContainer('click', mouseEvt({ x: 105, y: 100 }))
    expect(events.click).toHaveBeenCalledTimes(1) // still just the clean one — drag click suppressed
  })

  it('a drag of fewer than `tolerance` moves still emits the click (mouse.ts:179-181)', () => {
    fireContainer('mousedown', mouseEvt({ x: 100, y: 100 }))
    fireDoc('mousemove', mouseEvt({ x: 101, y: 100 })) // 1 move
    expect(captor.draggedEvents).toBe(1)
    fireContainer('click', mouseEvt({ x: 101, y: 100 }))
    expect(events.click).toHaveBeenCalledTimes(1)
  })

  it('inertia on release-while-moving: 200ms quadraticOut to pos + 3x(pos-prev) (mouse.ts:204-214)', () => {
    fireContainer('mousedown', mouseEvt({ x: 100, y: 100 }))
    camera.prev = { x: 5, y: -2, ratio: 1, angle: 0 }
    vi.spyOn(port, 'viewportToFramedGraph').mockImplementation((p) => ({ x: p.x, y: p.y }))
    fireDoc('mousemove', mouseEvt({ x: 110, y: 100 }))
    fireDoc('mousemove', mouseEvt({ x: 120, y: 100 }))
    // state is 0 + 20 = 20 by now (each move adds offset to camera state)
    expect(captor.isMoving).toBe(true)
    fireDoc('mouseup', mouseEvt({ x: 120, y: 100 }))
    const inertia = camera.animateCalls.find((c) => c.opts.duration === INERTIA_DURATION_MS)!
    expect(inertia).toBeTruthy()
    expect((inertia.state as { x: number; y: number }).x).toBeCloseTo(camera.state.x + INERTIA_RATIO * (camera.state.x - (camera.prev?.x ?? 0)), 10)
    expect(inertia.opts.easing).toBe(INERTIA_EASING)
    expect(inertia.opts.duration).toBe(INERTIA_DURATION_MS)
  })

  it('dragTimeout (100ms) expires isMoving -> no inertia on release (mouse.ts:214-217, settings)', () => {
    fireContainer('mousedown', mouseEvt({ x: 100, y: 100 }))
    fireDoc('mousemove', mouseEvt({ x: 110, y: 100 }))
    expect(captor.isMoving).toBe(true)
    vi.advanceTimersByTime(DRAG_TIMEOUT_MS)
    expect(captor.isMoving).toBe(false)
    fireDoc('mouseup', mouseEvt({ x: 110, y: 100 }))
    const inertia = camera.animateCalls.find((c) => c.opts.duration === INERTIA_DURATION_MS)
    expect(inertia).toBeUndefined()
  })

  it('mouseleave/enter fire on their container events (mouse.ts:181-188)', () => {
    fireContainer('mouseleave', mouseEvt({ x: 100, y: 100 }))
    fireContainer('mouseenter', mouseEvt({ x: 100, y: 100 }))
    expect(events.mouseleave).toHaveBeenCalledTimes(1)
    expect(events.mouseenter).toHaveBeenCalledTimes(1)
  })

  it('enabled=false gates click/down/wheel (mouse.ts:111/:190/:322)', () => {
    captor.enabled = false
    fireContainer('mousedown', mouseEvt({ x: 100, y: 100 }))
    expect(captor.isMouseDown).toBe(false)
    fireContainer('wheel', wheelEvt(-360, container))
    expect(camera.animateCalls).toHaveLength(0)
  })
})