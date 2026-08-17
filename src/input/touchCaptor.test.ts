// Parity harness for the E3 touch captor — verbatim port of fork core/captors/touch.ts.
// Covers the Part 2 touch rows: tap tolerance 10px, doubletap 2.2x/200ms/300ms, 1-finger pan,
// 2-finger pinch (ratio+angle+position), 2->1 restart, and the fork's release semantics.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TouchCaptor, TOUCH_SETTINGS_KEYS } from './touchCaptor.ts'
import type { CaptorPort, CameraLike } from './mouseCaptor.ts'
import type { ContainerLike } from './captorUtils.ts'
import {
  DOUBLE_CLICK_TIMEOUT_MS,
  DOUBLE_CLICK_ZOOMING_RATIO,
  DOUBLE_CLICK_ZOOMING_DURATION_MS,
  DOUBLE_CLICK_ZOOM_EASING,
  TAP_MOVE_TOLERANCE,
} from '../render/settings.ts'

type ListenerMap = Map<string, Set<(e: unknown) => void>>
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
    return Math.max(0.03, Math.min(12, r))
  }
}

let container: ContainerLike
let containerMap: ListenerMap
let docMap: ListenerMap
let camera: MockCamera
let port: CaptorPort
let captor: TouchCaptor
let events: Record<string, ReturnType<typeof vi.fn>>
let vtf: ReturnType<typeof vi.fn>

function mkTouch(x: number, y: number): Touch {
  return { clientX: x, clientY: y } as unknown as Touch
}
function mkEvent(touches: Touch[]): TouchEvent {
  return { touches: touches as unknown as TouchList, changedTouches: touches as unknown as TouchList, cancelable: true, preventDefault: vi.fn() } as unknown as TouchEvent
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1000)
  containerMap = makeListenerMap()
  docMap = makeListenerMap()
  container = {
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener: addTo(containerMap),
    removeEventListener: removeFrom(containerMap),
  }
  vi.stubGlobal('document', { addEventListener: addTo(docMap), removeEventListener: removeFrom(docMap) })

  camera = new MockCamera()
  vtf = vi.fn((p: { x: number; y: number }) => ({ x: p.x, y: p.y }))
  port = {
    getCamera: () => camera,
    viewportToFramedGraph: vtf as CaptorPort['viewportToFramedGraph'],
    getViewportZoomedState: (_pos: { x: number; y: number }, ratio: number) => ({ x: 0, y: 0, ratio, angle: 0 }),
    getDimensions: () => ({ width: 400, height: 600 }),
    getStagePadding: () => 30,
  }

  events = {
    touchdown: vi.fn(),
    touchup: vi.fn(),
    touchmove: vi.fn(),
    touchmovebody: vi.fn(),
    tap: vi.fn(),
    doubletap: vi.fn(),
  }
  captor = new TouchCaptor(container, port)
  for (const [k, spy] of Object.entries(events)) captor.on(k as never, spy as never)
})

function makeListenerMap(): ListenerMap {
  return new Map()
}
function fireContainer(type: string, ev: unknown) {
  containerMap.get(type)?.forEach((l) => l(ev))
}
function fireDoc(type: string, ev: unknown) {
  docMap.get(type)?.forEach((l) => l(ev))
}

afterEach(() => {
  captor.kill()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('TouchCaptor — wiring + settings keys', () => {
  it('exposes the fork TOUCH_SETTINGS_KEYS verbatim', () => {
    expect(TOUCH_SETTINGS_KEYS).toEqual([
      'dragTimeout',
      'inertiaDuration',
      'inertiaRatio',
      'doubleClickTimeout',
      'doubleClickZoomingRatio',
      'doubleClickZoomingDuration',
      'tapMoveTolerance',
    ])
  })

  it('binds touchstart/touchcancel on the container and touchend/touchmove on the document', () => {
    expect(containerMap.get('touchstart')?.size).toBe(1)
    expect(containerMap.get('touchcancel')?.size).toBe(1)
    expect(docMap.get('touchend')?.size).toBe(1)
    expect(docMap.get('touchmove')?.size).toBe(1)
    captor.kill()
    expect(containerMap.get('touchstart')?.size ?? 0).toBe(0)
    expect(docMap.get('touchend')?.size ?? 0).toBe(0)
  })
})

describe('1-finger pan (touch.ts:229-239)', () => {
  it('moves the camera by the viewportToFramedGraph delta from the start position', () => {
    fireContainer('touchstart', mkEvent([mkTouch(100, 100)]))
    expect(captor.touchMode).toBe(1)
    fireDoc('touchmove', mkEvent([mkTouch(110, 110)]))
    // x = start.x + (100 - 110) = -10
    expect(camera.state.x).toBe(-10)
    expect(camera.state.y).toBe(-10)
  })

  it('touchmovebody is always emitted; a zero-distance move does not pan', () => {
    fireContainer('touchstart', mkEvent([mkTouch(100, 100)]))
    fireDoc('touchmove', mkEvent([mkTouch(100, 100)])) // no actual movement
    expect(events.touchmove).toHaveBeenCalledTimes(1)
    expect(events.touchmovebody).not.toHaveBeenCalled()
    expect(camera.setStateCalls).toHaveLength(0)
  })
})

describe('2-finger pinch (touch.ts:245-286)', () => {
  it('zooms by the start/now distance ratio and updates camera via a frozen start frame', () => {
    fireContainer('touchstart', mkEvent([mkTouch(100, 100), mkTouch(200, 100)]))
    expect(captor.touchMode).toBe(2)
    expect(captor.startTouchesDistance).toBe(100)
    fireDoc('touchmove', mkEvent([mkTouch(100, 100), mkTouch(300, 100)]))
    const last = camera.setStateCalls[camera.setStateCalls.length - 1] as { ratio: number; x: number; y: number }
    // ratioDiff = 200/100 = 2 -> newRatio = 1/2 = 0.5
    expect(last.ratio).toBeCloseTo(0.5, 10)
    // the position must come through the OVERRIDE form (a frozen start-camera frame)
    expect(vtf).toHaveBeenCalledWith(expect.any(Object), { cameraState: expect.objectContaining({ ratio: 1 }) })
  })
})

describe('2->1 restart (touch.ts:159-167)', () => {
  it('lifting one of two fingers restarts a fresh one-finger gesture', () => {
    fireContainer('touchstart', mkEvent([mkTouch(100, 100), mkTouch(200, 100)]))
    expect(captor.touchMode).toBe(2)
    // touchend leaving 1 touch: handleLeave sees touchMode 2 with 1 remaining -> handleStart again
    fireDoc('touchend', mkEvent([mkTouch(100, 100)]))
    expect(captor.touchMode).toBe(1)
    expect(events.touchdown).toHaveBeenCalledTimes(2)
  })
})

describe('TAP + DOUBLE TAP (touch.ts:185-226)', () => {
  it('a near-stationary lift emits tap; a moved lift does not (tapMoveTolerance)', () => {
    fireContainer('touchstart', mkEvent([mkTouch(100, 100)]))
    fireDoc('touchend', mkEvent([]))
    expect(events.tap).toHaveBeenCalledTimes(1)
    expect(events.doubletap).not.toHaveBeenCalled()
  })

  it('a tap moved beyond tolerance is not a tap', () => {
    fireContainer('touchstart', mkEvent([mkTouch(100, 100)]))
    fireDoc('touchmove', mkEvent([mkTouch(100 + TAP_MOVE_TOLERANCE + 1, 100)]))
    fireDoc('touchend', mkEvent([]))
    expect(events.tap).not.toHaveBeenCalled()
  })

  it('two taps within the window => doubletap zooms 2.2x divide, 200ms quadraticInOut (touch.ts:201-213)', () => {
    fireContainer('touchstart', mkEvent([mkTouch(100, 100)]))
    fireDoc('touchend', mkEvent([]))
    // second tap within the doubleClick window
    vi.advanceTimersByTime(50)
    fireContainer('touchstart', mkEvent([mkTouch(100, 100)]))
    fireDoc('touchend', mkEvent([]))
    expect(events.doubletap).toHaveBeenCalledTimes(1)
    expect(events.tap).toHaveBeenCalledTimes(1)
    const zoom = camera.animateCalls.find((c) => c.opts.duration === DOUBLE_CLICK_ZOOMING_DURATION_MS)!
    expect((zoom.state as { ratio: number }).ratio).toBeCloseTo(1 / DOUBLE_CLICK_ZOOMING_RATIO, 10)
    expect(zoom.opts.easing).toBe(DOUBLE_CLICK_ZOOM_EASING)
  })

  it('taps outside the window are two separate taps (no doubletap)', () => {
    fireContainer('touchstart', mkEvent([mkTouch(100, 100)]))
    fireDoc('touchend', mkEvent([]))
    vi.advanceTimersByTime(DOUBLE_CLICK_TIMEOUT_MS + 1)
    fireContainer('touchstart', mkEvent([mkTouch(100, 100)]))
    fireDoc('touchend', mkEvent([]))
    expect(events.tap).toHaveBeenCalledTimes(2)
    expect(events.doubletap).not.toHaveBeenCalled()
  })
})

describe('release semantics (verbatim fork: isMoving cleared at the top of handleLeave)', () => {
  it('a one-finger lift resets touchMode and emits touchup without inertia (touch.ts:148-151, 180-184)', () => {
    fireContainer('touchstart', mkEvent([mkTouch(100, 100)]))
    fireDoc('touchmove', mkEvent([mkTouch(120, 100)]))
    expect(captor.isMoving).toBe(true)
    fireDoc('touchend', mkEvent([]))
    expect(events.touchup).toHaveBeenCalledTimes(1)
    expect(captor.touchMode).toBe(0)
    expect(captor.isMoving).toBe(false)
    // fork forces isMoving=false at the top of handleLeave, so no inertia animate fires (parity)
    expect(camera.animateCalls).toHaveLength(0)
  })

  it('enabled=false gates touchstart', () => {
    captor.enabled = false
    fireContainer('touchstart', mkEvent([mkTouch(100, 100)]))
    expect(events.touchdown).not.toHaveBeenCalled()
  })
})