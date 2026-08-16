import { describe, it, expect } from 'vitest'
import { createRafLoop } from './rafLoop.ts'

// A manual scheduler: tests drive ticks with synthetic timestamps and count request/cancel calls.
function testScheduler() {
  let nextHandle = 1
  let clock = 0
  const pending = new Map<number, (now: number) => void>()
  let requests = 0
  let cancels = 0
  return {
    scheduler: {
      request(cb: (now: number) => void) {
        requests += 1
        const handle = nextHandle++
        pending.set(handle, cb)
        return handle
      },
      cancel(handle: number) {
        cancels += 1
        pending.delete(handle)
      },
      now: () => clock,
    },
    setNow(value: number) { clock = value },
    /** Fire every pending frame callback at `now` (each tick re-requests, like real rAF). */
    step(now: number) {
      clock = now
      const frames = [...pending.values()]
      pending.clear()
      for (const cb of frames) cb(now)
    },
    pendingFrames: () => pending.size,
    requestCount: () => requests,
    cancelCount: () => cancels,
  }
}

describe('createRafLoop', () => {
  it('add/remove drive active(), size, and replace-on-re-add', () => {
    const { scheduler } = testScheduler()
    const loop = createRafLoop(scheduler)
    expect(loop.active()).toEqual([])
    expect(loop.size).toBe(0)
    loop.add(() => {}, { id: 'a' })
    loop.add(() => {}, { id: 'b' })
    expect(loop.active()).toEqual(['a', 'b'])
    expect(loop.size).toBe(2)
    loop.add(() => {}, { id: 'a' }) // replace, not duplicate
    expect(loop.size).toBe(2)
    loop.remove('a')
    expect(loop.active()).toEqual(['b'])
    loop.remove('missing') // safe for unknown ids
    expect(loop.size).toBe(1)
  })

  it('self-starts on the first add and self-stops on the last remove', () => {
    const sched = testScheduler()
    const loop = createRafLoop(sched.scheduler)
    expect(loop.running).toBe(false)
    expect(sched.requestCount()).toBe(0)
    loop.add(() => {}, { id: 'a' })
    expect(loop.running).toBe(true)
    expect(sched.requestCount()).toBe(1)
    loop.add(() => {}, { id: 'b' }) // already running: no second request
    expect(sched.requestCount()).toBe(1)
    loop.remove('a')
    expect(loop.running).toBe(true)
    expect(sched.cancelCount()).toBe(0)
    loop.remove('b')
    expect(loop.running).toBe(false)
    expect(sched.cancelCount()).toBe(1)
    expect(sched.pendingFrames()).toBe(0)
  })

  it('iterates callbacks in insertion order with (dt, now)', () => {
    const sched = testScheduler()
    const loop = createRafLoop(sched.scheduler)
    const calls: [string, number, number][] = []
    loop.add((dt, now) => calls.push(['a', dt, now]), { id: 'a' })
    loop.add((dt, now) => calls.push(['b', dt, now]), { id: 'b' })
    sched.step(100)
    sched.step(116)
    expect(calls).toEqual([
      ['a', 0, 100], ['b', 0, 100], // first tick of the span: no previous timestamp, dt 0
      ['a', 16, 116], ['b', 16, 116],
    ])
  })

  it('a callback removing itself mid-tick leaves the rest of the snapshot intact', () => {
    const sched = testScheduler()
    const loop = createRafLoop(sched.scheduler)
    const calls: string[] = []
    loop.add(() => { calls.push('a'); loop.remove('a') }, { id: 'a' })
    loop.add(() => calls.push('b'), { id: 'b' })
    sched.step(0)
    expect(calls).toEqual(['a', 'b'])
    sched.step(16)
    expect(calls).toEqual(['a', 'b', 'b'])
  })

  it('a lone callback removing itself mid-tick stops the loop (no orphan frame)', () => {
    const sched = testScheduler()
    const loop = createRafLoop(sched.scheduler)
    let ticks = 0
    loop.add(() => { ticks += 1; loop.remove('only') }, { id: 'only' })
    sched.step(0)
    expect(ticks).toBe(1)
    expect(loop.running).toBe(false)
    expect(sched.pendingFrames()).toBe(0)
  })

  it('a callback ADDED mid-tick first runs on the NEXT tick (snapshot semantics)', () => {
    const sched = testScheduler()
    const loop = createRafLoop(sched.scheduler)
    const calls: string[] = []
    loop.add(() => {
      calls.push('a')
      if (!loop.active().includes('late')) loop.add(() => calls.push('late'), { id: 'late' })
    }, { id: 'a' })
    sched.step(0)
    expect(calls).toEqual(['a'])
    sched.step(16)
    expect(calls).toEqual(['a', 'a', 'late'])
  })

  it('fps smooths over the last five observed deltas — 60Hz and 120Hz cadences read true', () => {
    const sched = testScheduler()
    const loop = createRafLoop(sched.scheduler)
    loop.add(() => {}, { id: 'a' })
    for (let i = 0; i <= 6; i++) sched.step(i * (1000 / 60))
    expect(loop.fps()).toBeCloseTo(60, 5)
    // Switch to a 120Hz cadence: after five more deltas the window holds only 120Hz samples.
    const base = 6 * (1000 / 60)
    for (let i = 1; i <= 5; i++) sched.step(base + i * (1000 / 120))
    expect(loop.fps()).toBeCloseTo(120, 5)
  })

  it('fps with fewer than five samples smooths over what it has; zero samples reads 0', () => {
    const sched = testScheduler()
    const loop = createRafLoop(sched.scheduler)
    expect(loop.fps()).toBe(0)
    loop.add(() => {}, { id: 'a' })
    sched.step(0)
    expect(loop.fps()).toBe(0) // one tick, no delta yet
    sched.step(20)
    expect(loop.fps()).toBeCloseTo(50, 5) // one 20ms delta
    sched.step(30)
    expect(loop.fps()).toBeCloseTo(2000 / 30, 5) // two deltas: 20 + 10
  })

  it('fps while parked reports the last measured value, with running false', () => {
    const sched = testScheduler()
    const loop = createRafLoop(sched.scheduler)
    loop.add(() => {}, { id: 'a' })
    for (let i = 0; i <= 5; i++) sched.step(i * 10)
    loop.remove('a')
    expect(loop.running).toBe(false)
    expect(loop.fps()).toBeCloseTo(100, 5)
  })

  it('a parked gap never enters the fps window or reaches callbacks as a delta', () => {
    const sched = testScheduler()
    const loop = createRafLoop(sched.scheduler)
    const dts: number[] = []
    loop.add(dt => dts.push(dt), { id: 'a' })
    sched.step(0)
    sched.step(10)
    loop.remove('a')
    // Parked for 5 seconds, then re-added.
    loop.add(dt => dts.push(dt), { id: 'a' })
    sched.step(5010)
    sched.step(5020)
    expect(dts).toEqual([0, 10, 0, 10])
    expect(loop.fps()).toBeCloseTo(100, 5)
  })

  describe('animate', () => {
    it('hands eased progress at known timestamps and an exact final t === 1, once', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const ticks: [number, number][] = []
      loop.animate((t, dt) => ticks.push([t, dt]), {
        duration: 100,
        easing: t => t * t,
        id: 'anim',
      })
      expect(loop.active()).toEqual(['anim'])
      sched.step(25)
      sched.step(50)
      sched.step(100) // exactly the duration: the final tick
      sched.step(116) // nothing left to run
      expect(ticks).toEqual([[0.0625, 0], [0.25, 25], [1, 50]])
      expect(loop.active()).toEqual([])
      expect(loop.running).toBe(false)
    })

    it('resolves done("completed") after the final tick', async () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const order: string[] = []
      const handle = loop.animate(t => order.push(`tick:${t}`), { duration: 50 })
      void handle.done.then(outcome => order.push(`done:${outcome}`))
      sched.step(50)
      await Promise.resolve()
      expect(order).toEqual(['tick:1', 'done:completed'])
    })

    it('easing defaults to linear', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const ticks: number[] = []
      loop.animate(t => ticks.push(t), { duration: 100 })
      sched.step(30)
      expect(ticks).toEqual([0.3])
    })

    it('cancel by handle stops ticks and resolves done("cancelled") without a final tick', async () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const ticks: number[] = []
      const handle = loop.animate(t => ticks.push(t), { duration: 100, id: 'anim' })
      sched.step(25)
      handle.cancel()
      expect(loop.active()).toEqual([])
      sched.step(100)
      expect(ticks).toEqual([0.25])
      await expect(handle.done).resolves.toBe('cancelled')
    })

    it('cancel by id on the store does the same', async () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const handle = loop.animate(() => {}, { duration: 100, id: 'anim' })
      loop.cancel('anim')
      await expect(handle.done).resolves.toBe('cancelled')
      expect(loop.running).toBe(false)
    })

    it('starting a new animation under the same id cancels the predecessor first', async () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const first: number[] = []
      const second: number[] = []
      const a = loop.animate(t => first.push(t), { duration: 100, id: 'anim' })
      sched.step(50)
      const b = loop.animate(t => second.push(t), { duration: 100, id: 'anim' })
      await expect(a.done).resolves.toBe('cancelled')
      sched.setNow(50)
      sched.step(100)
      sched.step(150)
      expect(first).toEqual([0.5])
      expect(second).toEqual([0.5, 1])
      expect(loop.size).toBe(0)
      await expect(b.done).resolves.toBe('completed')
      // The superseded handle's cancel is identity-guarded: it must not touch the successor.
      const c = loop.animate(() => {}, { duration: 100, id: 'anim' })
      b.cancel()
      expect(loop.active()).toEqual(['anim'])
      c.cancel()
    })

    it('zero duration fires one tick at t === 1 on the next frame, never synchronously', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const ticks: number[] = []
      loop.animate(t => ticks.push(t), { duration: 0 })
      expect(ticks).toEqual([])
      sched.step(0)
      expect(ticks).toEqual([1])
      sched.step(16)
      expect(ticks).toEqual([1])
      expect(loop.running).toBe(false)
    })

    it('fire-and-forget leaks nothing: registration and settler leave on completion', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      loop.animate(() => {}, { duration: 10 }) // handle discarded, done never awaited
      sched.step(10)
      expect(loop.size).toBe(0)
      expect(loop.running).toBe(false)
      expect(sched.pendingFrames()).toBe(0)
    })

    it('generates distinct ids when none is given', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const a = loop.animate(() => {}, { duration: 100 })
      const b = loop.animate(() => {}, { duration: 100 })
      expect(a.id).not.toBe(b.id)
      expect(loop.active()).toEqual([a.id, b.id])
      a.cancel()
      b.cancel()
    })

    it('the final tick body may start a same-id successor without being deregistered', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const ticks: string[] = []
      loop.animate(t => {
        ticks.push(`first:${t}`)
        if (t === 1) loop.animate(u => ticks.push(`second:${u}`), { duration: 10, id: 'chain' })
      }, { duration: 10, id: 'chain' })
      sched.step(10)
      expect(loop.active()).toEqual(['chain'])
      sched.step(20)
      expect(ticks).toEqual(['first:1', 'second:1'])
      expect(loop.size).toBe(0)
    })
  })

  describe('before / after (the one-shot phase queues)', () => {
    it('tick order is before -> registered (insertion order) -> after, with (dt, now) args', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const calls: [string, number, number][] = []
      loop.add((dt, now) => calls.push(['a', dt, now]), { id: 'a' })
      sched.step(100) // establish a previous timestamp so the next dt is measured
      calls.length = 0
      loop.before((dt, now) => calls.push(['before', dt, now]))
      loop.after((dt, now) => calls.push(['after', dt, now]))
      sched.step(116)
      expect(calls).toEqual([
        ['before', 16, 116],
        ['a', 16, 116],
        ['after', 16, 116],
      ])
    })

    it('both queues are one-shot and FIFO', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const calls: string[] = []
      loop.add(() => {}, { id: 'keepalive' })
      loop.before(() => calls.push('b1'))
      loop.before(() => calls.push('b2'))
      loop.after(() => calls.push('a1'))
      loop.after(() => calls.push('a2'))
      sched.step(0)
      expect(calls).toEqual(['b1', 'b2', 'a1', 'a2'])
      sched.step(16)
      expect(calls).toEqual(['b1', 'b2', 'a1', 'a2']) // nothing runs twice
    })

    it('a before posted during the before-flush spills to the next frame', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const calls: string[] = []
      loop.add(() => calls.push('frame'), { id: 'frame' })
      loop.before(() => {
        calls.push('outer')
        loop.before(() => calls.push('inner'))
      })
      sched.step(0)
      expect(calls).toEqual(['outer', 'frame'])
      sched.step(16)
      expect(calls).toEqual(['outer', 'frame', 'inner', 'frame'])
    })

    it('an after posted during the after-flush spills to the next frame', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const calls: string[] = []
      loop.add(() => calls.push('frame'), { id: 'frame' })
      loop.after(() => {
        calls.push('outer')
        loop.after(() => calls.push('inner'))
      })
      sched.step(0)
      expect(calls).toEqual(['frame', 'outer'])
      sched.step(16)
      expect(calls).toEqual(['frame', 'outer', 'frame', 'inner'])
    })

    it('an after posted BY a registered callback runs at the end of that same frame', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const calls: string[] = []
      loop.add(() => {
        calls.push('frame')
        loop.after(() => calls.push('after'))
      }, { id: 'frame' })
      loop.add(() => calls.push('later-registration'), { id: 'z' })
      sched.step(0)
      // The after runs AFTER every registered callback, not right after its poster.
      expect(calls).toEqual(['frame', 'later-registration', 'after'])
    })

    it('a before posted BY a registered callback runs on the NEXT frame', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const calls: string[] = []
      let posted = false
      loop.add(() => {
        calls.push('frame')
        if (!posted) {
          posted = true
          loop.before(() => calls.push('before'))
        }
      }, { id: 'frame' })
      sched.step(0)
      expect(calls).toEqual(['frame'])
      sched.step(16)
      expect(calls).toEqual(['frame', 'before', 'frame'])
    })

    it('a before posted while parked wakes the loop, runs once, and the loop stops again', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const calls: string[] = []
      expect(loop.running).toBe(false)
      loop.before(() => calls.push('before'))
      expect(loop.running).toBe(true)
      sched.step(0)
      expect(calls).toEqual(['before'])
      expect(loop.running).toBe(false)
      expect(sched.pendingFrames()).toBe(0)
    })

    it('an after posted outside a frame (parked) wakes the loop and runs at the end of the next frame', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const calls: string[] = []
      loop.after(() => calls.push('after'))
      expect(loop.running).toBe(true)
      sched.step(0)
      expect(calls).toEqual(['after'])
      expect(loop.running).toBe(false)
      expect(sched.pendingFrames()).toBe(0)
    })

    it('self-stop is deferred while a queue is pending (a lone animation finishing with a posted after)', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const calls: string[] = []
      loop.animate(t => {
        calls.push(`anim:${t}`)
        if (t === 1) loop.after(() => calls.push('after'))
      }, { duration: 10, id: 'anim' })
      // The final tick deregisters the animation (size drops to 0 mid-tick), but the pending
      // after still runs at the end of this same frame before the loop stops.
      sched.step(10)
      expect(calls).toEqual(['anim:1', 'after'])
      expect(loop.running).toBe(false)
      expect(sched.pendingFrames()).toBe(0)
    })

    it('interleaves with animate and tweenTo: before precedes their ticks, after follows them', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const calls: string[] = []
      const subject = { x: 0 }
      loop.animate(t => calls.push(`anim:${t}`), { duration: 100, id: 'anim' })
      loop.tweenTo(subject, { x: 100 }, { duration: 100, id: 'tween' })
      loop.before(() => calls.push(`before:x=${subject.x}`))
      loop.after(() => calls.push(`after:x=${subject.x}`))
      sched.step(50)
      // before saw the tween's PREVIOUS value (nothing had ticked yet); after saw this tick's.
      expect(calls).toEqual(['before:x=0', 'anim:0.5', 'after:x=50'])
      expect(subject.x).toBe(50)
      loop.cancel('anim')
      loop.cancel('tween')
    })

    it('a parked wake through before() hands dt 0 (no parked gap leaks into the queues)', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      loop.add(() => {}, { id: 'a' })
      sched.step(0)
      sched.step(10)
      loop.remove('a')
      const dts: number[] = []
      loop.before(dt => dts.push(dt))
      sched.step(5000)
      expect(dts).toEqual([0])
    })
  })

  describe('tweenTo', () => {
    it('eases nested numeric leaves in place at known timestamps', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const subject = { x: 0, nested: { y: 10 }, arr: [0, 100] }
      loop.tweenTo(subject, { x: 100, nested: { y: 20 }, arr: [10, 0] }, { duration: 100 })
      sched.step(50)
      expect(subject).toEqual({ x: 50, nested: { y: 15 }, arr: [5, 50] })
    })

    it('writes exact target values on the final tick and keeps every reference stable', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const nested = { y: 0.1 }
      const arr = [0.1, 0.1]
      const subject = { x: 0.1, nested, arr }
      loop.tweenTo(subject, { x: 0.3, nested: { y: 0.3 }, arr: [0.3, 0.3] }, { duration: 100 })
      sched.step(30)
      sched.step(100)
      expect(subject.x).toBe(0.3) // verbatim, not 0.1 + (0.3 - 0.1) * 1
      expect(subject.nested).toBe(nested)
      expect(subject.arr).toBe(arr)
      expect(subject.nested.y).toBe(0.3)
      expect(subject.arr).toEqual([0.3, 0.3])
    })

    it('partial targets leave unnamed leaves untouched', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const subject = { x: 0, y: 7, nested: { a: 1, b: 2 } }
      loop.tweenTo(subject, { x: 10, nested: { a: 3 } }, { duration: 100 })
      sched.step(100)
      expect(subject).toEqual({ x: 10, y: 7, nested: { a: 3, b: 2 } })
    })

    it('retargeting under the same id starts from the mid-flight values (ping/pong continuity)', () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const subject = { x: 0 }
      loop.tweenTo(subject, { x: 100 }, { duration: 100, id: 'pong' })
      sched.step(50)
      const midFlight = subject.x
      expect(midFlight).toBe(50)
      // Reverse: the new tween's `from` is the value on the subject RIGHT NOW.
      loop.tweenTo(subject, { x: 0 }, { duration: 100, id: 'pong' })
      sched.step(100) // halfway through the reversed tween
      expect(subject.x).toBeCloseTo(midFlight / 2, 10)
      sched.step(150)
      expect(subject.x).toBe(0)
      expect(loop.size).toBe(0)
    })

    it('same-id retarget settles the predecessor as cancelled', async () => {
      const sched = testScheduler()
      const loop = createRafLoop(sched.scheduler)
      const subject = { x: 0 }
      const a = loop.tweenTo(subject, { x: 100 }, { duration: 100, id: 'pong' })
      sched.step(50)
      const b = loop.tweenTo(subject, { x: 0 }, { duration: 50, id: 'pong' })
      await expect(a.done).resolves.toBe('cancelled')
      sched.setNow(50)
      sched.step(100)
      await expect(b.done).resolves.toBe('completed')
    })
  })
})
