// THE OWNED CAMERA (docs/sigma-ectomy-plan.md Part 3 + 4, E4 session 1).
//
// Verbatim port of the fork's state machine (`core/camera.ts`) MINUS its own
// requestAnimationFrame chain; `animate()` IS today's `patchedAnimate`
// (GraphView.tsx:1804-1828) made the implementation. The fork's rAF recursion
// (camera.ts:227/:233) is replaced by a registration on the app's single rAF store (`raf`),
// exactly as GraphView already does — so after E5 this class keeps the camera without any
// instance patch.
//
// CITATIONS into core/camera.ts:
//   fields + ctor initial state        :58-89        getState/hasState/getPreviousState :100-126
//   getBoundedRatio/validateState      :128-147      isAnimated                          :149-153
//   setState/updateState               :155-177      animate (flag-before-final)          :198-239
//   animatedReset                      :311-321
//
// CLAMPS: minRatio/maxRatio default to the app pins (MIN_CAMERA_RATIO 0.03 / MAX_CAMERA_RATIO 12
// from the feel-change seam) — the fork defaults them null and sigma's constructor fills them from
// settings; owned here they ARE the pins. getBoundedRatio still tolerates null (validateState only
// clamps when the bound is a number), so a caller may clear a bound and the port stays faithful.
//
// `isAnimated()` reads the tween flag natively (not the fork's private `nextFrame`). The
// flag-before-final-setState invariant — the load-bearing guarantee the band demotion relies on
// (plan Part 2; GraphView.tsx:1886-1892) — is preserved: `tweenLive` drops BEFORE the final
// setState so the `updated` that ends an animation arrives at rest.
//
// The rAF store is INJECTED (defaults to the app singleton) so node tests drive ticks manually —
// the same seams rafLoop.test.ts and cameraTween.test.ts use.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { TypedEmitter } from '../input/captorUtils.ts'
import { CAMERA_ANIMATE_DEFAULTS, createCameraTween, resolveCameraEasing } from '../lib/cameraTween.ts'
import { raf, type RafStore } from '../lib/rafLoop.ts'
import { CAMERA_DEFAULT_MAX_RATIO, CAMERA_DEFAULT_MIN_RATIO } from './settings.ts'

export interface CameraStateLike {
  x: number
  y: number
  ratio: number
  angle: number
}

export interface CameraAnimateOptions {
  easing?: string
  duration?: number
}

/** The 'updated' event payload. */
export type CameraUpdatedEvent = (state: CameraStateLike) => void

export interface CameraEvents {
  updated: CameraUpdatedEvent
}

let cameraSeq = 0

/** The camera class. Extends the owned `TypedEmitter` (input/captorUtils) so the 'updated' event
 *  is node-testable and the app's cameraInbox subscribes exactly as it did under sigma. E6 moved
 *  this off node's `events` module: that import only ever resolved in the browser bundle because
 *  the deleted sigma dependency dragged in the `events` polyfill. */
export class Camera extends TypedEmitter<CameraEvents> {
  x = 0.5
  y = 0.5
  angle = 0
  ratio = 1

  minRatio: number | null = CAMERA_DEFAULT_MIN_RATIO
  maxRatio: number | null = CAMERA_DEFAULT_MAX_RATIO
  enabledZooming = true
  enabledPanning = true
  enabledRotation = true

  animationCallback?: () => void

  private previousState: CameraStateLike | null = null
  private enabled = true
  private tweenLive = false
  private readonly tweenId: string
  private readonly rafStore: RafStore

  constructor(rafStore: RafStore = raf) {
    super()
    this.rafStore = rafStore
    this.tweenId = `camtween-${++cameraSeq}`
    // State (camera.ts:83-88)
    this.previousState = this.getState()
  }

  /** Static constructor from a full state (camera.ts:93-96). */
  static from(state: CameraStateLike): Camera {
    const camera = new Camera()
    return camera.setState(state)
  }

  enable(): this {
    this.enabled = true
    return this
  }

  disable(): this {
    this.enabled = false
    return this
  }

  /** :fp camera.ts:100-105 */
  getState(): CameraStateLike {
    return { x: this.x, y: this.y, angle: this.angle, ratio: this.ratio }
  }

  /** :fp camera.ts:108-115 */
  hasState(state: CameraStateLike): boolean {
    return this.x === state.x && this.y === state.y && this.ratio === state.ratio && this.angle === state.angle
  }

  /** :fp camera.ts:118-126 */
  getPreviousState(): CameraStateLike | null {
    const state = this.previousState
    if (!state) return null
    return { x: state.x, y: state.y, angle: state.angle, ratio: state.ratio }
  }

  /** :fp camera.ts:128-135 */
  getBoundedRatio(ratio: number): number {
    let r = ratio
    if (typeof this.minRatio === 'number') r = Math.max(r, this.minRatio)
    if (typeof this.maxRatio === 'number') r = Math.min(r, this.maxRatio)
    return r
  }

  /** :fp camera.ts:138-148 — respects the enabled* flags and the ratio clamps. */
  validateState(state: Partial<CameraStateLike>): Partial<CameraStateLike> {
    const validatedState: Partial<CameraStateLike> = {}
    if (this.enabledPanning && typeof state.x === 'number') validatedState.x = state.x
    if (this.enabledPanning && typeof state.y === 'number') validatedState.y = state.y
    if (this.enabledZooming && typeof state.ratio === 'number') validatedState.ratio = this.getBoundedRatio(state.ratio)
    if (this.enabledRotation && typeof state.angle === 'number') validatedState.angle = state.angle
    return validatedState
  }

  /** :fp camera.ts:149-153 — reads the tween flag natively. */
  isAnimated(): boolean {
    return this.tweenLive
  }

  /** :fp camera.ts:155-177 */
  setState(state: Partial<CameraStateLike>): this {
    if (!this.enabled) return this

    this.previousState = this.getState()

    const validState = this.validateState(state)
    if (typeof validState.x === 'number') this.x = validState.x
    if (typeof validState.y === 'number') this.y = validState.y
    if (typeof validState.ratio === 'number') this.ratio = validState.ratio
    if (typeof validState.angle === 'number') this.angle = validState.angle

    if (!this.hasState(this.previousState)) this.emit('updated', this.getState())

    return this
  }

  /** :fp camera.ts:178-182 */
  updateState(updater: (state: CameraStateLike) => Partial<CameraStateLike>): this {
    this.setState(updater(this.getState()))
    return this
  }

  /** The fork's animate (camera.ts:185-239) with the rAF chain replaced by a registration on the
   *  injected store — the E3 `patchedAnimate` (GraphView.tsx:1804-1828) made the
   *  implementation. */
  animate(state: Partial<CameraStateLike>, opts?: Partial<CameraAnimateOptions>, callback?: () => void): void | Promise<void> {
    if (!callback) return new Promise<void>(resolve => { this.animate(state, opts, resolve) })
    // (camera.ts:204-207): a disabled camera animates nothing and never invokes the callback.
    if (!this.enabled) return

    const options = { ...CAMERA_ANIMATE_DEFAULTS, ...opts }
    const tween = createCameraTween(this.getState(), this.validateState(state))

    // Superseding the in-flight animation invokes its callback first (camera.ts:230-238).
    if (this.tweenLive) {
      const superseded = this.animationCallback
      this.animationCallback = undefined
      superseded?.()
    }
    this.animationCallback = callback
    this.tweenLive = true

    this.rafStore.animate(t => {
      if (t === 1) {
        // THE INVARIANT (camera.ts:202-204): flag down BEFORE the final setState, so the last
        // `updated` of the animation arrives with isAnimated() === false.
        this.tweenLive = false
        this.setState(tween.step(1))
        const finished = this.animationCallback
        this.animationCallback = undefined
        finished?.()
      } else {
        this.setState(tween.step(t))
      }
    }, { duration: options.duration, easing: resolveCameraEasing(options.easing), id: this.tweenId })
  }

  /**
   * Release everything this camera holds on the outside world: its rAF registration and its
   * listeners. The fork has no equivalent (its animate chain is a self-terminating rAF recursion
   * it simply lets run out), but ours is a registration on the SHARED singleton store, so a
   * killed renderer that left a tween live would keep ticking a dead camera every frame and keep
   * the loop awake. `remove` settles the animation 'cancelled' WITHOUT a final t===1 tick
   * (rafLoop.ts:248-252), so killing mid-tween does not sneak a last setState through.
   *
   * StrictMode discipline: the tween id is per-INSTANCE (`camtween-N`), so even without this a
   * re-mounted camera could not collide with the dead one's registration — but the dead one would
   * still be running. Called from GraphRenderer.kill().
   */
  kill(): void {
    this.rafStore.remove(this.tweenId)
    this.tweenLive = false
    this.animationCallback = undefined
    this.removeAllListeners()
  }

  /** :fp camera.ts:311-321 — reset to the home state (0.5, 0.5, ratio 1, angle 0). */
  animatedReset(options?: Partial<CameraAnimateOptions>): Promise<void> {
    return this.animate({ x: 0.5, y: 0.5, ratio: 1, angle: 0 }, options) as Promise<void>
  }
}
