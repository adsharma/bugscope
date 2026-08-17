// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import { describe, it, expect } from 'vitest'
import { Camera } from './camera.ts'
import { createRafLoop } from '../lib/rafLoop.ts'
import type { RafStore } from '../lib/rafLoop.ts'
import { MIN_CAMERA_RATIO, MAX_CAMERA_RATIO } from './settings.ts'

// A manual scheduler: tests drive ticks with synthetic timestamps (same shape as rafLoop.test.ts).
function testScheduler() {
  let nextHandle = 1
  let clock = 0
  const pending = new Map<number, (now: number) => void>()
  return {
    scheduler: {
      request(cb: (now: number) => void) {
        const handle = nextHandle++
        pending.set(handle, cb)
        return handle
      },
      cancel(handle: number) { pending.delete(handle) },
      now: () => clock,
    },
    setNow(value: number) { clock = value },
    step(now: number) {
      clock = now
      const frames = [...pending.values()]
      pending.clear()
      for (const cb of frames) cb(now)
    },
    pendingFrames: () => pending.size,
  }
}

function makeCamera(): { camera: Camera; sched: ReturnType<typeof testScheduler>; raf: RafStore; step: (t: number) => void } {
  const sched = testScheduler()
  const raf = createRafLoop(sched.scheduler)
  const camera = new Camera(raf)
  return { camera, sched, raf, step: (t) => sched.step(t) }
}

describe('Camera state machine (core/camera.ts verbatim)', () => {
  it('starts at the fork home state (0.5, 0.5, angle 0, ratio 1) and previous state equals it', () => {
    const { camera } = makeCamera()
    expect(camera.getState()).toEqual({ x: 0.5, y: 0.5, angle: 0, ratio: 1 })
    expect(camera.getPreviousState()).toEqual(camera.getState())
  })

  it('getBoundedRatio clamps to the app pins 0.03 / 12 (camera.ts:128-135)', () => {
    const { camera } = makeCamera()
    expect(camera.getBoundedRatio(5)).toBe(5)
    expect(camera.getBoundedRatio(0.001)).toBe(MIN_CAMERA_RATIO)
    expect(camera.getBoundedRatio(50)).toBe(MAX_CAMERA_RATIO)
  })

  it('setState applies a validated state and emits `updated` only on change (camera.ts:155-177)', () => {
    const { camera } = makeCamera()
    const updated: unknown[] = []
    camera.on('updated', s => updated.push(s))
    camera.setState({ ratio: 3 })
    expect(camera.ratio).toBe(3)
    camera.setState({ ratio: 3 }) // no change -> no emit
    expect(updated.length).toBe(1)
    expect(updated[0]).toEqual({ x: 0.5, y: 0.5, angle: 0, ratio: 3 })
  })

  it('setState respects the enabled* flags through validateState', () => {
    const { camera } = makeCamera()
    camera.enabledPanning = false
    camera.enabledZooming = false
    camera.enabledRotation = false
    camera.setState({ x: 9, y: 9, ratio: 9, angle: 9 })
    // Nothing may move.
    expect(camera.getState()).toEqual({ x: 0.5, y: 0.5, angle: 0, ratio: 1 })
  })

  it('validateState clamps ratio but not position/angle, and reflects enabling', () => {
    const { camera } = makeCamera()
    expect(camera.validateState({ ratio: 100 })).toEqual({ ratio: MAX_CAMERA_RATIO })
    expect(camera.validateState({ x: -3, y: 4, angle: 0.5, ratio: 0.001 }))
      .toEqual({ x: -3, y: 4, angle: 0.5, ratio: MIN_CAMERA_RATIO })
    camera.enabledRotation = false
    expect(camera.validateState({ angle: 0.5 })).toEqual({})
  })

  it('disable() makes setState and animate no-ops (camera.ts:204-207)', () => {
    const { camera } = makeCamera()
    camera.disable()
    camera.setState({ ratio: 2 })
    expect(camera.ratio).toBe(1)
    let cbCalled = false
    camera.animate({ ratio: 2 }, {}, () => { cbCalled = true })
    expect(cbCalled).toBe(false)
    expect(camera.isAnimated()).toBe(false)
  })

  it('hasState / getState round-trip', () => {
    const { camera } = makeCamera()
    camera.setState({ x: 1, y: 2, ratio: 3, angle: 4 })
    const s = camera.getState()
    expect(camera.hasState(s)).toBe(true)
    expect(camera.hasState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 })).toBe(false)
  })

  it('updateState runs the updater against getState()', () => {
    const { camera } = makeCamera()
    camera.updateState(s => ({ x: s.x + 1, ratio: s.ratio * 2 }))
    expect(camera.x).toBe(1.5)
    expect(camera.ratio).toBe(2)
  })
})

describe('Camera.animate (the E3 patchedAnimate made the implementation)', () => {
  it('isAnimated() is true mid-tween and false after the final tick', () => {
    const { camera, step } = makeCamera()
    expect(camera.isAnimated()).toBe(false)
    camera.animate({ ratio: 4 }, {}, () => {})
    expect(camera.isAnimated()).toBe(true) // registered immediately
    step(75) // t = 75/150 = 0.5 mid-tween
    expect(camera.isAnimated()).toBe(true)
    expect(camera.ratio).toBeGreaterThan(1)
    step(150) // final tick
    expect(camera.isAnimated()).toBe(false)
  })

  it('reaches the EXACT target on completion (camera.ts:204 setState(validState))', () => {
    const { camera, step } = makeCamera()
    camera.animate({ ratio: 8, x: 0.2 }, {}, () => {})
    step(150)
    expect(camera.ratio).toBe(8)
    expect(camera.x).toBe(0.2)
  })

  it('flag drops BEFORE the final setState: the completion `updated` arrives at rest (camera.ts:202-204)', () => {
    const { camera, step } = makeCamera()
    const animatingAtEmission: boolean[] = []
    camera.on('updated', () => animatingAtEmission.push(camera.isAnimated()))
    camera.animate({ ratio: 3 }, {}, () => {})
    step(150)
    expect(camera.isAnimated()).toBe(false)
    // The LAST updated emission (the final setState's) must have seen the flag already down.
    expect(animatingAtEmission[animatingAtEmission.length - 1]).toBe(false)
  })

  it('invokes the callback exactly once on completion', () => {
    const { camera, step } = makeCamera()
    let calls = 0
    camera.animate({ ratio: 2 }, {}, () => { calls += 1 })
    step(150)
    expect(calls).toBe(1)
  })

  it('a REPLACING animate() invokes the superseded callback immediately (camera.ts:230-238)', () => {
    const { camera, step } = makeCamera()
    let callsA = 0
    let callsB = 0
    camera.animate({ ratio: 6 }, {}, () => { callsA += 1 })
    step(30) // mid-tween A (clock -> 30)
    camera.animate({ ratio: 9 }, {}, () => { callsB += 1 })
    expect(callsA).toBe(1) // superseded -> fired now
    step(180) // B started at clock 30, so its 150ms ends at 180
    expect(callsB).toBe(1)
    expect(callsA).toBe(1) // not double-fired
    expect(camera.ratio).toBe(9)
  })

  it('returns a Promise (resolving on completion) when no callback is given', async () => {
    const { camera, step } = makeCamera()
    const p = camera.animate({ ratio: 5 }) as Promise<void>
    let resolved = false
    p.then(() => { resolved = true })
    step(150)
    await p
    expect(resolved).toBe(true)
    expect(camera.ratio).toBe(5)
  })

  it('applies the easing through the tween (a linear-ish eased midpoint between from/to)', () => {
    const { camera, step } = makeCamera()
    // quadraticInOut at t=0.5 is exactly 0.5 (symmetric), so no-op; use a far-from-midpoint case
    // to confirm interpolation actually happened, but the endpoint is the real contract:
    camera.animate({ x: 0.5 + 1, ratio: 4 }, {}, () => {})
    step(75)
    expect(camera.x).toBeGreaterThan(0.5)
    expect(camera.x).toBeLessThan(1.5)
    step(150)
    expect(camera.x).toBe(1.5)
  })

  it('animatedReset animates to the home state and resolves (camera.ts:311-321)', async () => {
    const { camera, step } = makeCamera()
    camera.setState({ x: 0.1, y: 0.9, ratio: 12, angle: 0.5 })
    const p = camera.animatedReset()
    step(150)
    await p
    expect(camera.getState()).toEqual({ x: 0.5, y: 0.5, angle: 0, ratio: 1 })
  })

  it('partial targets leave untouched keys at their current value (the fork\'s partial semantics)', () => {
    const { camera, step } = makeCamera()
    camera.setState({ x: 0.1, y: 0.9, ratio: 12 })
    camera.animate({ ratio: 2 }, {}, () => {}) // only ratio moves
    step(150)
    expect(camera.ratio).toBe(2)
    expect(camera.x).toBe(0.1) // untouched
    expect(camera.y).toBe(0.9) // untouched
  })

  it('each Camera instance owns a distinct rAF id (multiple cameras do not clobber)', () => {
    const sched = testScheduler()
    const raf = createRafLoop(sched.scheduler)
    const a = new Camera(raf)
    const b = new Camera(raf)
    a.animate({ ratio: 2 }, {}, () => {})
    b.animate({ ratio: 3 }, {}, () => {})
    expect(raf.active().length).toBe(2)
    expect(raf.active()[0]).not.toBe(raf.active()[1])
  })
})

describe('Camera.kill (the E4s2 teardown seam)', () => {
  it('cancels a live tween without sneaking a final setState through, and drops listeners', () => {
    const { camera, raf, step } = makeCamera()
    const updates: unknown[] = []
    camera.on('updated', state => updates.push(state))
    camera.animate({ ratio: 4 }, { duration: 400 }, () => {})
    step(200)
    const midRatio = camera.ratio
    expect(camera.isAnimated()).toBe(true)
    expect(raf.size).toBe(1)

    camera.kill()

    // `remove` settles the animation 'cancelled' WITHOUT a t===1 tick, so the camera stays where
    // the interruption found it rather than snapping to the target.
    expect(raf.size).toBe(0)
    expect(camera.isAnimated()).toBe(false)
    expect(camera.ratio).toBe(midRatio)

    const before = updates.length
    camera.setState({ ratio: 9 })
    expect(updates).toHaveLength(before)
  })

  it('is safe with no tween in flight', () => {
    const { camera, raf } = makeCamera()
    camera.kill()
    camera.kill()
    expect(raf.size).toBe(0)
  })
})
