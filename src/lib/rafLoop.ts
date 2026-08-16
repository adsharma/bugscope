// Originally vendored from unstoppable@996723a — demos/happy-path/src/rafLoop.ts. Phase 12b
// evolved it in place into the app's rAF STORE, and it is now substantially ours; what survives of
// the original is the seam and the shape: one loop, one Map, ids as keys, replace-on-re-add,
// lazy in both directions (self-starts on the first add, self-stops when the last callback
// leaves). Everything else — the injected scheduler, the (dt, now) callback arguments, the
// active()/size/fps()/running introspection, and the timed-animation primitive — is new here.
//
// WHY ONE LOOP. Every rAF callback is a separate scheduler client (on Apple hardware, a separate
// CADisplayLink client co-paced with the compositor), and multiple clients cost real phase noise
// even when their callbacks do nothing — sub-frame microjitter that frame-granularity profilers
// cannot see. So the app registers ANIMATIONS on this store instead of taking frames from the
// browser: one requestAnimationFrame callback exists in the entire app (the `tick` below), and it
// exists only while something is registered. A parked app is zero scheduler clients.
//
// The RafHandle interface (lib/sage/force/raf.ts) neither vendored package ships an implementation
// of — on purpose: owning a scheduler is a HOST job. This store satisfies that shape structurally
// (a zero-arg callback is assignable to a (dt, now) one), so vendored consumers could take the
// singleton as-is.

/** The scheduler seam, for tests: node tests drive ticks manually with synthetic timestamps. */
import { applyTweenPlan, applyTweenPlanFinal, compileTweenPlan } from './objectTween.ts'
import type { TweenTargetOf } from './objectTween.ts'

export interface RafScheduler {
  /** Schedule `cb` for the next frame; returns a cancellation handle. */
  request(cb: (now: number) => void): number
  cancel(handle: number): void
  /** The clock animations measure elapsed time against. Same timebase as the tick timestamps. */
  now(): number
}

/**
 * A per-frame callback. `dt` is the measured delta since the loop's previous tick in ms — 0 on
 * the first tick of a running span (no previous timestamp; a parked gap is never handed out as a
 * delta). `now` is the scheduler's frame timestamp.
 */
export type RafCallback = (dt: number, now: number) => void

export type AnimationOutcome = 'completed' | 'cancelled'

export interface AnimateOptions {
  /** Total duration in ms. `<= 0` means one tick at t === 1 on the NEXT frame (never synchronous —
   *  everything rides the loop, and re-entrant completion would surprise every caller). */
  duration: number
  /** Progress curve over [0, 1]. Default linear. NOTE: the final tick bypasses it (exact 1). */
  easing?: (t01: number) => number
  /** Explicit id. Starting a new animation under a LIVE id cancels/replaces the old one first
   *  (the sigma-fork camera semantics: a new animate cancels the previous). Omitted, the store
   *  generates one. */
  id?: string
}

export interface AnimationHandle {
  id: string
  /**
   * Resolves AFTER the final tick with 'completed', or with 'cancelled' when the animation was
   * cancelled/replaced/removed before finishing (no final tick in that case). Never rejects —
   * fire-and-forget callers must not be an unhandled-rejection hazard.
   */
  done: Promise<AnimationOutcome>
  cancel(): void
}

export interface RafStore {
  /** Register a per-frame callback under a stable id; re-adding an id replaces the callback. */
  add(fn: RafCallback, opts: { id: string }): void
  /** Deregister by id. Safe for an unknown id. Removing a live animation settles it 'cancelled'. */
  remove(id: string): void
  /**
   * A timed animation: fire-and-forget, awaitable, cancellable. `onTick` receives EASED progress
   * t ∈ [0, 1] plus the frame dt. The final tick fires with t exactly === 1 (bypassing the easing
   * — endpoints are exact by construction), exactly once; the id is deregistered BEFORE that final
   * call (so `onTick(1, …)` may start a fresh animation under the same id), and `done` resolves
   * after it returns.
   */
  animate(onTick: (t: number, dt: number) => void, opts: AnimateOptions): AnimationHandle
  /**
   * An OBJECT TWEEN: smooth in-place interpolation of the live `ref` object's numeric leaves
   * toward `target`
   * (numbers, nested objects, equal-length number arrays — lib/objectTween.ts documents every
   * rule). Compiles a flat plan once at start (allocation lives here), then rides the animation
   * primitive with a zero-allocation apply per tick; the final tick writes `to`'s values
   * verbatim. `from` is captured from the subject's CURRENT values at start, so retargeting
   * under the same id (which cancels/replaces per the animate rules) reverses smoothly from
   * wherever the interrupted tween left the subject — ping/pong continuity by construction.
   */
  tweenTo<T extends object>(ref: T, target: TweenTargetOf<T>, opts: AnimateOptions): AnimationHandle
  /** Cancel an animation by id (alias of remove — kept for call-site intent). */
  cancel(id: string): void
  /** The registered ids, insertion-ordered — animations included. Allocates a fresh array
   *  (introspection, not a per-frame hot path). */
  active(): string[]
  readonly size: number
  /**
   * Observed frame rate, smoothed over the last 5 measured deltas: fps = N·1000 / Σ(deltas ms).
   * Measured, never assumed — a 120Hz display reads ~120. With fewer than 5 samples it smooths
   * over what it has; with none ever, 0. While parked it reports the LAST measured value (the
   * ring survives a stop) — read `running` to interpret it.
   */
  fps(): number
  /** Is the loop's rAF live right now? False for a parked (empty) store. */
  readonly running: boolean
}

const FPS_WINDOW = 5

export function createRafLoop(scheduler?: Partial<RafScheduler>): RafStore {
  const sched: RafScheduler = {
    request: scheduler?.request ?? (cb => requestAnimationFrame(cb)),
    cancel: scheduler?.cancel ?? (handle => cancelAnimationFrame(handle)),
    now: scheduler?.now ?? (() => performance.now()),
  }

  const callbacks = new Map<string, RafCallback>()
  // An animation is just a registered callback with lifecycle; this map holds the one extra piece
  // — the promise resolver — so remove()/cancel() can settle it. Entries leave on settlement, so
  // a fire-and-forget animation leaks nothing once it completes.
  const settlers = new Map<string, (outcome: AnimationOutcome) => void>()
  let frame = 0
  let running = false
  let prevNow: number | null = null
  // The fps ring: the last FPS_WINDOW observed deltas, oldest first. Deliberately NOT cleared on
  // stop — fps() while parked answers with the last measured window.
  const deltas: number[] = []
  let anonymousIds = 0

  function tick(now: number) {
    // Schedule the next frame FIRST: a callback that empties the store mid-tick cancels exactly
    // this handle (stopIfEmpty), and one that re-adds afterwards schedules a fresh one.
    frame = sched.request(tick)
    const dt = prevNow === null ? 0 : now - prevNow
    if (prevNow !== null) {
      deltas.push(dt)
      if (deltas.length > FPS_WINDOW) deltas.shift()
    }
    prevNow = now
    // Snapshot: a callback may add/remove during the frame, and mutating the Map mid-iteration
    // would skip its neighbour. PINNED SEMANTICS: a callback ADDED mid-tick first runs on the
    // NEXT tick (it is not in this snapshot); a callback REMOVED mid-tick that has not run yet
    // this tick STILL runs (it is).
    for (const fn of [...callbacks.values()]) fn(dt, now)
  }

  function startIfIdle() {
    if (running) return
    running = true
    // A parked gap must not enter the fps ring or reach any callback as a delta.
    prevNow = null
    frame = sched.request(tick)
  }

  function stopIfEmpty() {
    if (callbacks.size !== 0 || !running) return
    sched.cancel(frame)
    frame = 0
    running = false
  }

  function remove(id: string) {
    callbacks.delete(id)
    const settle = settlers.get(id)
    if (settle) {
      settlers.delete(id)
      settle('cancelled')
    }
    stopIfEmpty()
  }

  function animate(onTick: (t: number, dt: number) => void, opts: AnimateOptions): AnimationHandle {
    const id = opts.id ?? `raf-anim-${++anonymousIds}`
    // Same-id replacement: the predecessor is cancelled (its `done` settles 'cancelled') before
    // the new animation registers — the sigma fork's camera.animate replace semantics.
    if (callbacks.has(id)) remove(id)
    const easing = opts.easing ?? ((t01: number) => t01)
    const startedAt = sched.now()
    let settle!: (outcome: AnimationOutcome) => void
    const done = new Promise<AnimationOutcome>(resolve => { settle = resolve })
    settlers.set(id, settle)
    callbacks.set(id, (dt, now) => {
      const t01 = opts.duration > 0 ? Math.min(1, (now - startedAt) / opts.duration) : 1
      if (t01 < 1) {
        onTick(easing(t01), dt)
        return
      }
      // The final tick: deregister FIRST (so the tick body may start a same-id successor
      // without this cleanup deleting it), fire exactly t === 1, settle after the tick returns.
      callbacks.delete(id)
      settlers.delete(id)
      onTick(1, dt)
      settle('completed')
      stopIfEmpty()
    })
    startIfIdle()
    return {
      id,
      done,
      // Identity-guarded: after a same-id REPLACEMENT, the superseded handle's cancel() must be
      // a no-op rather than killing the successor that now owns the id.
      cancel: () => { if (settlers.get(id) === settle) remove(id) },
    }
  }

  return {
    add(fn, opts) {
      callbacks.set(opts.id, fn)
      startIfIdle()
    },
    remove,
    cancel: remove,
    animate,
    tweenTo(ref, target, opts) {
      // Compiled at CALL time, so `from` is the ref's current — possibly mid-flight —
      // values: the predecessor under the same id has written the object up to its latest tick,
      // which is exactly what ping/pong continuity needs. Compile is also the t=0 snap
      // application (see objectTween.ts). animate() then handles the same-id cancel.
      const plan = compileTweenPlan(ref, target)
      return animate(t => {
        if (t === 1) applyTweenPlanFinal(plan)
        else applyTweenPlan(plan, t)
      }, opts)
    },
    active() {
      return [...callbacks.keys()]
    },
    get size() {
      return callbacks.size
    },
    fps() {
      if (deltas.length === 0) return 0
      let sum = 0
      for (const delta of deltas) sum += delta
      if (sum <= 0) return 0
      return (deltas.length * 1000) / sum
    },
    get running() {
      return running
    },
  }
}

/** The app's single loop — the ONE requestAnimationFrame client in the entire application. */
export const raf = createRafLoop()
