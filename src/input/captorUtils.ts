// Captor util functions + the shared typed event emitter — a verbatim port of the fork's
// `core/captors/captor.ts` free functions.
//
// E3 module rule (docs/sigma-ectomy-plan.md Part 7): `input/*` depends on viewTransform +
// settings + rafLoop and nothing React, and must not import the browser sigma root or touch the
// DOM beyond the injected element. So the `Sigma` dependency of the fork's captor.ts becomes
// nothing here; the DOM is reachable only through the `ContainerLike` an owning caller injects
// (the container element the mouse/touch captors are mounted on). Everything below is node-
// testable with a stubbed EventTarget-like container.
//
// The only NOTICED type change: the fork's `dom: HTMLElement` parameters become `ContainerLike`
// (a DOM element satisfies it structurally); everything else is line-for-line.
//
// RETAINED FORK NAME (E6, deliberate): `sigmaDefaultPrevented` / `preventSigmaDefault` keep the
// fork's spelling even though the fork itself is gone. They are not a dependency, they are the
// EVENT CONTRACT's vocabulary — the flag every captor sets, every dispatcher reads, and whose
// exact ordering against the hover emit is a pinned parity row (plan Part 2). Renaming them buys
// nothing and would silently un-anchor the port from the citations that prove it faithful.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { WHEEL_DELTA_DETAIL_FACTOR, WHEEL_DELTA_Y_FACTOR } from '../render/settings.ts'

// ---------------------------------------------------------------------------------------------
// Shared coordinate & event-payload types (replacing the fork's types.ts slice the captors use)
// ---------------------------------------------------------------------------------------------

export interface CoordinatesLike {
  x: number
  y: number
}

export interface DimensionsLike {
  width: number
  height: number
}

export interface CameraStateLike {
  x: number
  y: number
  angle: number
  ratio: number
}

export interface MouseCoordsLike extends CoordinatesLike {
  sigmaDefaultPrevented: boolean
  preventSigmaDefault(): void
  original: MouseEvent | TouchEvent
}

export interface WheelCoordsLike extends MouseCoordsLike {
  /** The delta an owned captor actually used (see getWheelDelta). */
  delta: number
}

export interface TouchCoordsLike {
  touches: CoordinatesLike[]
  previousTouches: CoordinatesLike[]
  sigmaDefaultPrevented: boolean
  preventSigmaDefault(): void
  original: TouchEvent
}

/**
 * The minimal surface an owned captor needs from its container element. A real HTMLElement
 * satisfies this structurally; a node test provides a stub with the same three operations. Kept
 * as small as the captors actually touch (captor.ts:32 calls only getBoundingClientRect;
 * mouse.ts binds/unbinds addEventListener/removeEventListener).
 */
export interface ContainerLike {
  getBoundingClientRect(): { left: number; top: number }
  // The low-level listener slot must accept heterogeneously-typed bound handlers under
  // strictFunctionTypes (method params are bivariant but our typed handlers are not assignable to
  // a single declared signature). `any` here is intentional and confined to elementary slots.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addEventListener(type: string, listener: (...args: any[]) => void, options?: boolean | AddEventListenerOptions): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  removeEventListener(type: string, listener: (...args: any[]) => void, options?: boolean | EventListenerOptions): void
}

// ---------------------------------------------------------------------------------------------
// TypedEventEmitter — a minimal port of the fork's TypedEventEmitter (types.ts:147) over Node's
// EventEmitter, reimplemented as a plain class so it runs in both the browser bundle and a node
// test without importing the `events` module.
// ---------------------------------------------------------------------------------------------

// The typed emitter's broad listener slot: it stores heterogeneously-typed handlers and calls them
// back through Parameters<Events[K]>, so `any` is the pragmatic, contained choice.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Listener = (...args: any[]) => void
// An events map bounded to callable values BUT WITHOUT an index signature, so concrete interfaces
// (MouseCaptorEvents, DispatcherEvents) satisfy it (they have no implicit index signature).
export type EventsMapping = Record<string, Listener>

export class TypedEmitter<Events extends { [K in keyof Events]: Listener }> {
  private listeners = new Map<keyof Events, Listener[]>()

  on<K extends keyof Events>(type: K, listener: Events[K]): this {
    const arr = this.listeners.get(type)
    if (arr) arr.push(listener)
    else this.listeners.set(type, [listener])
    return this
  }
  off<K extends keyof Events>(type: K, listener: Events[K]): this {
    return this.removeListener(type, listener)
  }
  removeListener<K extends keyof Events>(type: K, listener: Events[K]): this {
    const arr = this.listeners.get(type)
    if (!arr) return this
    const i = arr.indexOf(listener)
    if (i >= 0) arr.splice(i, 1)
    if (arr.length === 0) this.listeners.delete(type)
    return this
  }
  removeAllListeners(type?: keyof Events): this {
    if (type === undefined) this.listeners.clear()
    else this.listeners.delete(type)
    return this
  }
  /** beware: returns false when nobody is listening, exactly like the fork's emitter. */
  emit<K extends keyof Events>(type: K, ...args: Parameters<Events[K]>): boolean {
    const arr = this.listeners.get(type)
    if (!arr || arr.length === 0) return false
    for (const l of arr.slice()) l(...args)
    return true
  }
}

// ---------------------------------------------------------------------------------------------
// Free functions — verbatim port of captor.ts:23-141
// ---------------------------------------------------------------------------------------------

/**
 * Extract the local X and Y coordinates from a mouse event or touch object. If a DOM element is
 * given, it uses this element's offset to compute the position (this allows using events that are
 * not bound to the container itself and still have a proper position).
 * :fp captor.ts:31-38
 */
export function getPosition(e: MouseEvent | Touch, dom: ContainerLike): CoordinatesLike {
  const bbox = dom.getBoundingClientRect()
  return {
    x: e.clientX - bbox.left,
    y: e.clientY - bbox.top,
  }
}

/**
 * Convert mouse coords to sigma coords. :fp captor.ts:44-51
 */
export function getMouseCoords(e: MouseEvent, dom: ContainerLike): MouseCoordsLike {
  const res: MouseCoordsLike = {
    ...getPosition(e, dom),
    sigmaDefaultPrevented: false,
    preventSigmaDefault(): void {
      res.sigmaDefaultPrevented = true
    },
    original: e,
  }
  return res
}

/**
 * Takes a touch coords or a mouse coords, and always returns a clean mouse coords object.
 * :fp captor.ts:59-77
 */
export function cleanMouseCoords(e: MouseCoordsLike | TouchCoordsLike): MouseCoordsLike {
  const res: MouseCoordsLike =
    'x' in e
      ? e
      : {
          ...(e.touches[0] || e.previousTouches[0]),
          original: e.original,
          sigmaDefaultPrevented: e.sigmaDefaultPrevented,
          preventSigmaDefault: () => {
            e.sigmaDefaultPrevented = true
            res.sigmaDefaultPrevented = true
          },
        }
  return res
}

/**
 * Convert mouse wheel event coords to sigma coords. :fp captor.ts:85-91
 */
export function getWheelCoords(e: WheelEvent, dom: ContainerLike): WheelCoordsLike {
  return {
    ...getMouseCoords(e, dom),
    delta: getWheelDelta(e),
  }
}

const MAX_TOUCHES = 2

/** :fp captor.ts:93-97 */
export function getTouchesArray(touches: TouchList): Touch[] {
  const arr: Touch[] = []
  for (let i = 0, l = Math.min(touches.length, MAX_TOUCHES); i < l; i++) arr.push(touches[i])
  return arr
}

/**
 * Convert touch coords to sigma coords. :fp captor.ts:103-118 — the touch captor (E3 session 2)
 * consumes this via the same port; it lives here so both captors share the one verbatim source.
 */
export function getTouchCoords(e: TouchEvent, previousTouches: Touch[], dom: ContainerLike): TouchCoordsLike {
  const res: TouchCoordsLike = {
    touches: getTouchesArray(e.touches).map(touch => getPosition(touch, dom)),
    previousTouches: previousTouches.map(touch => getPosition(touch, dom)),
    sigmaDefaultPrevented: false,
    preventSigmaDefault(): void {
      res.sigmaDefaultPrevented = true
    },
    original: e,
  }
  return res
}

/**
 * Extract the wheel delta from a mouse event or touch object.
 * :fp captor.ts:124-131 — the exact extraction the Part 2 parity table pins:
 *   deltaY * -3/360, else detail / -9
 * The two factors come from the settings seam (WHEEL_DELTA_Y_FACTOR / WHEEL_DELTA_DETAIL_FACTOR,
 * settings.ts:128-133) rather than being written inline: settings.ts is where a feel change is
 * made, and a constant nothing reads is not a seam.
 */
export function getWheelDelta(e: WheelEvent): number {
  // TODO: check those ratios again to ensure a clean Chrome/Firefox compat
  if (typeof e.deltaY !== 'undefined') return e.deltaY * WHEEL_DELTA_Y_FACTOR
  if (typeof e.detail !== 'undefined') return e.detail * WHEEL_DELTA_DETAIL_FACTOR
  throw new Error('Captor: could not extract delta from event.')
}