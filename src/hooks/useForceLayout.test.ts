import { describe, it, expect, vi } from 'vitest'
import {
  DEFAULT_PARAMS, applyPlanParams, applySeedPlan, createKernelSlots, createLayoutHandle,
  diffTunableParams, foldTunableParams, startKernelBuild,
  type KernelBuildInput, type KernelSlots, type SeedPlan,
} from './useForceLayout.ts'
import { ANTIGRAVITY_LAYOUT_PARAMS } from '../lib/antigravity/mode.ts'
import type { ForceKernel, ForceParams, GraphInput } from '../lib/sage/force/core/types.ts'
import type { MutablePosition } from '../lib/forceSeam.ts'

// THE ASYNC CONTRACT, without a Worker.
//
// Node has no `Worker`, so `chooseKernelBackend` can never select the wasm backend here (that is
// asserted in lib/kernelBackend.test.ts and is deliberate — no suite in this repo spawns one). What
// CAN be proved headlessly is everything the hook does AROUND an async backend, which is where the
// bugs would live: the build token orphaning a kernel that resolved too late, the teardown killing
// an in-flight build so no worker leaks through a StrictMode double mount, the seed plan landing
// after init rather than before, and `tick()` staying honest while a step is in flight.
//
// So the kernel is a stub whose `init`/`step` resolve when this file says so, injected through
// `createKernel`. The build routine and the handle were extracted from the hook (they take a plain
// `KernelSlots` object rather than React refs) precisely so this file can drive them directly; the
// hook itself is two `useEffect`s over these two functions, and the real worker path is verified in
// the browser.

const PARAMS: ForceParams = {
  charge: -30, linkDistance: 30, linkStrength: 1,
  center: [0, 0], centerStrength: 0.05, velocityDecay: 0.4, dt: 1, theta: 0.9,
  alpha: 1, alphaDecay: 0.0228, alphaMin: 0.001, alphaTarget: 0,
}

// Lexical sort is buildIndex's contract, so 'a','b','c' are dense indices 0,1,2.
const GRAPH: GraphInput = {
  nodes: [{ id: 'c' }, { id: 'a' }, { id: 'b' }],
  edges: [{ source: 'a', target: 'b' }],
}

interface Deferred<T> { promise: Promise<T>; resolve: (value: T) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

/** A kernel that resolves when the test says so, and records everything done to it. */
class StubKernel implements ForceKernel {
  readonly ids = ['a', 'b', 'c']
  readonly log: string[] = []
  readonly seeds: Array<{ positions: number[]; alpha?: number }> = []
  disposed = 0
  settled = false
  initGate: Deferred<void> | null = null
  stepGate: Deferred<void> | null = null
  private xy = new Float32Array([10, 11, 20, 21, 30, 31])

  /** Omit seedPositions entirely (an OWN property, so the prototype's copy never shows through),
   *  to exercise the documented per-node fallback. */
  constructor(supportsSeed = true) {
    this.seedPositions = supportsSeed
      ? (positions: Float32Array, opts?: { alpha?: number }) => {
        this.log.push('seedPositions')
        this.seeds.push({ positions: Array.from(positions), alpha: opts?.alpha })
        this.xy = positions.slice()
      }
      : undefined
  }

  /** Every params object `init` was handed, snapshotted — so a test can ask what the kernel STARTED
   *  from rather than only what it was tuned to afterwards. */
  readonly initParams: ForceParams[] = []

  init(_graph: GraphInput, params: ForceParams): void | Promise<void> {
    this.log.push(`init:alpha=${params.alpha}`)
    this.initParams.push({ ...params })
    return this.initGate ? this.initGate.promise : undefined
  }

  step(): void | Promise<void> {
    this.log.push('step')
    return this.stepGate ? this.stepGate.promise : undefined
  }

  positions(): Float32Array { return this.xy }
  pin(i: number, x: number, y: number, reheat?: boolean): void { this.log.push(`pin:${i}:${x}:${y}:${reheat}`) }
  unpin(i: number, reheat?: boolean): void { this.log.push(`unpin:${i}:${reheat}`) }
  seedPositions?: (positions: Float32Array, opts?: { alpha?: number }) => void

  dispose(): void { this.disposed += 1 }
  get count(): number { return 3 }
  get indexOf(): (id: string) => number { return id => this.ids.indexOf(id) }
  get alpha(): number { return this.settled ? 0 : 1 }
  get isSettled(): boolean { return this.settled }
}

function build(slots: KernelSlots, kernel: ForceKernel, extra: Partial<KernelBuildInput> = {}) {
  return startKernelBuild(slots, {
    graphInput: GRAPH, params: PARAMS, seed: 1, offeredPlan: null,
    createKernel: () => kernel,
    ...extra,
  })
}

function plan(positions: Array<[string, MutablePosition]>, alpha?: number, input: GraphInput = GRAPH): SeedPlan {
  return { input, positions: new Map(positions), alpha }
}

describe('startKernelBuild — the synchronous path is unchanged', () => {
  it('publishes inside the call and does NOT fire onAsyncReady', () => {
    const slots = createKernelSlots()
    const k = new StubKernel()
    const onAsyncReady = vi.fn()
    build(slots, k, { onAsyncReady })
    expect(slots.kernel).toBe(k)
    expect(slots.ids).toEqual(['a', 'b', 'c'])   // buildIndex's lexical order, not input order
    expect(onAsyncReady).not.toHaveBeenCalled()  // the consumer's own effects have not run yet
  })

  it('hands the plan alpha to init, on the params COPY', () => {
    const slots = createKernelSlots()
    const k = new StubKernel()
    build(slots, k, { offeredPlan: plan([], 0.3) })
    expect(k.log[0]).toBe('init:alpha=0.3')
    expect(PARAMS.alpha).toBe(1)                 // the live params object is untouched
  })

  it('chooses ts-bh in node, whatever the graph size', () => {
    const slots = createKernelSlots()
    const seen: string[] = []
    const huge = { nodes: Array.from({ length: 50_000 }, (_, i) => ({ id: `n${i}` })), edges: [] }
    startKernelBuild(slots, {
      graphInput: huge, params: PARAMS, seed: 1, offeredPlan: null,
      createKernel: backend => { seen.push(backend); return new StubKernel() },
    })
    expect(seen).toEqual(['ts-bh'])              // no Worker here, so wasm is unreachable
  })
})

describe('startKernelBuild — the async path', () => {
  it('leaves NO kernel until init resolves, then publishes and notifies', async () => {
    const slots = createKernelSlots()
    const k = new StubKernel()
    k.initGate = deferred()
    const onAsyncReady = vi.fn()
    build(slots, k, { onAsyncReady })

    // The window the frame loop has to survive: no kernel, no ids, no positions.
    expect(slots.kernel).toBeNull()
    expect(slots.ids).toEqual([])
    const handle = createLayoutHandle(slots, { ...PARAMS })
    expect(handle.readPositions()).toBeNull()
    expect(handle.isSettled()).toBe(true)        // "nothing to step" reads as settled: the loop parks
    expect(handle.tick()).toBe(false)
    expect(handle.indexOf('a')).toBe(-1)
    expect(onAsyncReady).not.toHaveBeenCalled()

    k.initGate.resolve()
    await k.initGate.promise
    expect(slots.kernel).toBe(k)
    expect(handle.readPositions()).not.toBeNull()
    expect(onAsyncReady).toHaveBeenCalledTimes(1)
  })

  it('orphans a build the token has moved past — the StrictMode double mount', async () => {
    const slots = createKernelSlots()
    const first = new StubKernel(); first.initGate = deferred()
    const second = new StubKernel()
    const teardownFirst = build(slots, first)

    // StrictMode: mount, unmount (teardown), mount again — with the first init still in flight.
    teardownFirst()
    build(slots, second)
    expect(slots.kernel).toBe(second)

    first.initGate.resolve()
    await first.initGate.promise
    expect(slots.kernel).toBe(second)            // the late build did NOT clobber the live one
    expect(first.disposed).toBeGreaterThanOrEqual(1)
  })

  it('orphans a build superseded by a rebuild that did not tear it down first', async () => {
    const slots = createKernelSlots()
    const stale = new StubKernel(); stale.initGate = deferred()
    const fresh = new StubKernel()
    build(slots, stale)
    build(slots, fresh)                          // a new graph: bumps the token, no teardown call
    stale.initGate.resolve()
    await stale.initGate.promise
    expect(slots.kernel).toBe(fresh)
    expect(stale.disposed).toBe(1)               // …and the orphan's worker is terminated
  })

  it('disposes an in-flight build on unmount — the no-leaked-worker guarantee', async () => {
    const slots = createKernelSlots()
    const k = new StubKernel(); k.initGate = deferred()
    const teardown = build(slots, k)
    expect(k.disposed).toBe(0)
    teardown()
    expect(k.disposed).toBe(1)                   // terminated immediately, not on resolve
    k.initGate.resolve()
    await k.initGate.promise
    expect(slots.kernel).toBeNull()              // and the late publish stayed a no-op
    expect(k.disposed).toBe(2)                   // idempotent second dispose from publish's guard
  })

  it('seeds AFTER init, never before', async () => {
    const slots = createKernelSlots()
    const k = new StubKernel(); k.initGate = deferred()
    build(slots, k, { offeredPlan: plan([['a', { x: 1, y: 2 }]], 0.3) })
    expect(k.log).toEqual(['init:alpha=0.3'])    // nothing seeded while the kernel does not exist
    k.initGate.resolve()
    await k.initGate.promise
    expect(k.log).toEqual(['init:alpha=0.3', 'seedPositions'])
  })

  it('drops a build with no graph, and tears down the previous kernel', () => {
    const slots = createKernelSlots()
    const k = new StubKernel()
    build(slots, k)
    startKernelBuild(slots, { graphInput: null, params: PARAMS, seed: 1, offeredPlan: null })
    expect(slots.kernel).toBeNull()
    expect(slots.ids).toEqual([])
    expect(k.disposed).toBe(1)
  })
})

describe('applySeedPlan — ONE bulk call, with the per-node loop as the fallback', () => {
  it('paints the plan over the kernel\'s own positions and sends a single seedPositions', () => {
    const slots = createKernelSlots()
    const k = new StubKernel()
    build(slots, k, { offeredPlan: plan([['a', { x: -1, y: -2 }], ['c', { x: 7, y: 8 }]], 0.3) })
    expect(k.log.filter(entry => entry === 'seedPositions')).toHaveLength(1)
    // 'b' (dense index 1) is not in the plan, so it keeps the 20,21 the kernel's init gave it.
    expect(k.seeds[0].positions).toEqual([-1, -2, 20, 21, 7, 8])
    expect(k.seeds[0].alpha).toBe(0.3)
    expect(k.log).not.toContain('pin:0:-1:-2:false')  // no per-node traffic at all
  })

  it('omits the alpha option entirely when the plan has none', () => {
    const k = new StubKernel()
    applySeedPlan(k, plan([['a', { x: 1, y: 2 }]]))
    expect(k.seeds[0].alpha).toBeUndefined()
  })

  it('ignores ids that are not in this kernel', () => {
    const k = new StubKernel()
    applySeedPlan(k, plan([['ghost', { x: 99, y: 99 }], ['b', { x: 5, y: 6 }]]))
    expect(k.seeds[0].positions).toEqual([10, 11, 5, 6, 30, 31])
  })

  it('is idempotent — StrictMode applies the same plan twice for the same layout', () => {
    const k = new StubKernel()
    const p = plan([['a', { x: -1, y: -2 }]], 0.3)
    applySeedPlan(k, p)
    const first = k.seeds[0].positions
    applySeedPlan(k, p)
    expect(k.seeds[1].positions).toEqual(first)
  })

  it('falls back to pin/unpin(false) pairs on a kernel without seedPositions', () => {
    const k = new StubKernel(false)
    expect(k.seedPositions).toBeUndefined()
    applySeedPlan(k, plan([['a', { x: -1, y: -2 }], ['c', { x: 7, y: 8 }]], 0.3))
    // reheat=false on both halves: a warm start is a position write, not a perturbation.
    expect(k.log).toEqual(['pin:0:-1:-2:false', 'unpin:0:false', 'pin:2:7:8:false', 'unpin:2:false'])
  })

  it('is not applied at all when the plan belongs to a different graph', () => {
    const slots = createKernelSlots()
    const k = new StubKernel()
    const other: GraphInput = { nodes: [{ id: 'a' }], edges: [] }
    build(slots, k, { offeredPlan: plan([['a', { x: 1, y: 2 }]], 0.3, other) })
    expect(k.log).toEqual(['init:alpha=1'])      // cold start, and NOT the foreign plan's alpha
  })
})

describe('applyPlanParams — the dense channel seam (antigravity)', () => {
  it('assigns present values and DELETES undefined ones', () => {
    const live: ForceParams = { ...PARAMS, collideMul: new Float32Array([1, 2]) }
    applyPlanParams(live, { collideRadius: 10, collideMul: undefined })
    expect(live.collideRadius).toBe(10)
    // "Absent", not "present and undefined": the kernel's byte-identical reduction is the absent case.
    expect('collideMul' in live).toBe(false)
  })

  it('lands on the live params object BEFORE init, so the init copy carries it too', () => {
    const slots = createKernelSlots()
    const k = new StubKernel()
    const live: ForceParams = { ...PARAMS }
    const radial = { parentIndex: new Int32Array([-1, -1, -1]), angle: new Float32Array(3), strength: 0.6, ring: 1.4 }
    startKernelBuild(slots, {
      graphInput: GRAPH, params: live, seed: 1,
      offeredPlan: { input: GRAPH, positions: new Map(), alpha: 0.3, params: { radial } },
      createKernel: () => k,
    })
    expect(live.radial).toBe(radial)             // identity: the kernel reads this very object
    expect(k.log[0]).toBe('init:alpha=0.3')      // …and the alpha copy still happened after it
  })

  it('is not applied when the plan belongs to a different graph', () => {
    const slots = createKernelSlots()
    const live: ForceParams = { ...PARAMS }
    const other: GraphInput = { nodes: [{ id: 'a' }], edges: [] }
    startKernelBuild(slots, {
      graphInput: GRAPH, params: live, seed: 1,
      offeredPlan: { input: other, positions: new Map(), params: { collideRadius: 10 } },
      createKernel: () => new StubKernel(),
    })
    expect(live.collideRadius).toBeUndefined()
  })
})

describe('startKernelBuild — backendOverride', () => {
  it('outranks the QA global', () => {
    const slots = createKernelSlots()
    const seen: string[] = []
    const globals = globalThis as Record<string, unknown>
    globals.KERNEL_BACKEND_OVERRIDE = 'wasm'
    try {
      startKernelBuild(slots, {
        graphInput: GRAPH, params: { ...PARAMS }, seed: 1, offeredPlan: null,
        backendOverride: 'ts-bh',
        createKernel: backend => { seen.push(backend); return new StubKernel() },
      })
    } finally {
      delete globals.KERNEL_BACKEND_OVERRIDE
    }
    expect(seen).toEqual(['ts-bh'])
  })

  it('is absent on every other build (the globals still govern)', () => {
    const slots = createKernelSlots()
    const seen: string[] = []
    startKernelBuild(slots, {
      graphInput: GRAPH, params: { ...PARAMS }, seed: 1, offeredPlan: null,
      createKernel: backend => { seen.push(backend); return new StubKernel() },
    })
    expect(seen).toEqual(['ts-bh'])              // node has no Worker; wasm is unreachable either way
  })
})

describe('createLayoutHandle.wake — the parked-sim wake', () => {
  it('sets alpha absolutely through the bulk seed, moving nothing', () => {
    const slots = createKernelSlots()
    const k = new StubKernel()
    build(slots, k)
    const before = Array.from(k.positions())
    const handle = createLayoutHandle(slots, { ...PARAMS })
    expect(handle.wake(0.5)).toBe(true)
    expect(k.seeds).toHaveLength(1)
    expect(k.seeds[0].alpha).toBe(0.5)
    expect(k.seeds[0].positions).toEqual(before) // the kernel's own positions, handed back verbatim
  })

  it('is a no-op with no kernel, and on a backend without the bulk seed', () => {
    const empty = createKernelSlots()
    expect(createLayoutHandle(empty, { ...PARAMS }).wake(0.5)).toBe(false)

    const slots = createKernelSlots()
    build(slots, new StubKernel(false))
    expect(createLayoutHandle(slots, { ...PARAMS }).wake(0.5)).toBe(false)
  })
})

describe('createLayoutHandle.tick — the async step contract', () => {
  it('drops a re-entrant tick but keeps reporting the sim as advancing', async () => {
    const slots = createKernelSlots()
    const k = new StubKernel()
    k.stepGate = deferred()
    build(slots, k)
    const handle = createLayoutHandle(slots, { ...PARAMS })

    expect(handle.tick()).toBe(true)             // step posted; positions land next frame
    expect(slots.busy).toBe(true)
    expect(handle.tick()).toBe(true)             // …and this frame does NOT double-step
    expect(k.log.filter(entry => entry === 'step')).toHaveLength(1)

    k.stepGate.resolve()
    await k.stepGate.promise
    expect(slots.busy).toBe(false)               // the reply released the guard
    expect(handle.tick()).toBe(true)
    expect(k.log.filter(entry => entry === 'step')).toHaveLength(2)
  })

  it('reports a settled async kernel as not advancing, so the loop can park', () => {
    const slots = createKernelSlots()
    const k = new StubKernel()
    k.stepGate = deferred()
    build(slots, k)
    const handle = createLayoutHandle(slots, { ...PARAMS })
    handle.tick()
    k.settled = true                             // the CPU-side alpha mirror cooled mid-flight
    expect(handle.tick()).toBe(false)            // busy, but honestly settled
    expect(handle.isSettled()).toBe(true)
  })

  it('does not let a step in flight against a DISPOSED kernel unstick the next one', async () => {
    const slots = createKernelSlots()
    const stale = new StubKernel()
    stale.stepGate = deferred()
    build(slots, stale)
    const handle = createLayoutHandle(slots, { ...PARAMS })
    handle.tick()
    expect(slots.busy).toBe(true)

    const next = new StubKernel()
    next.stepGate = deferred()
    build(slots, next)                           // rebuild resets the guard itself
    expect(slots.busy).toBe(false)
    handle.tick()                                // the NEW kernel's step owns the guard now
    expect(slots.busy).toBe(true)

    stale.stepGate.resolve()
    await stale.stepGate.promise
    expect(slots.busy).toBe(true)                // the dead kernel's reply changed nothing
  })
})

// THE LIVE TUNING DIFF, and the leak it exists to close. `liveParams` is created once per mount and
// mutated in place, so an assign-only diff can only ever ADD: a key that disappears from the prop
// stays at the value the last render set it to, forever. Antigravity mode's three parameters ride
// exactly this channel, so that is not a corner case — it is "one visit to the mode permanently
// changes the physics of every later ladder picture".
describe('diffTunableParams — a key that DISAPPEARS is a reset, not a silence', () => {
  // The effect's own loop: diff, then apply the diff to the live object the way handle.setParams does.
  const apply = (
    live: ForceParams,
    params: Partial<ForceParams> | undefined,
  ): Partial<ForceParams> | null => {
    const changed = diffTunableParams(live, params)
    if (changed) Object.assign(live, changed)
    return changed
  }

  it('takes a mode\'s parameters and gives every one of them back on exit', () => {
    // The app's own params (App.tsx layoutParams, data view) and the mount they built.
    const live: ForceParams = { ...DEFAULT_PARAMS, linkDistance: 40 }

    // ENTER: the mode merges its three over the app's.
    const entered = apply(live, { linkDistance: 40, ...ANTIGRAVITY_LAYOUT_PARAMS })
    expect(entered).toEqual(ANTIGRAVITY_LAYOUT_PARAMS)
    expect(live.collideRadius).toBe(10)

    // EXIT: the prop is the app's own params again, and the mode's keys are simply absent.
    const exited = apply(live, { linkDistance: 40 })
    expect(exited).not.toBeNull()
    // collideRadius has no default at all, so its reset target is undefined — which is what makes
    // applyCollision early-return again instead of colliding the whole picture at radius 10.
    expect(live.collideRadius).toBeUndefined()
    expect(live.charge).toBe(DEFAULT_PARAMS.charge)
    expect(live.alphaDecay).toBe(DEFAULT_PARAMS.alphaDecay)
    // Nothing the caller still sends moved with them.
    expect(live.linkDistance).toBe(40)

    // …and the ladder's physics is now BYTE-IDENTICAL to a mount that never entered the mode.
    expect(live).toEqual({ ...DEFAULT_PARAMS, linkDistance: 40, collideRadius: undefined })
    expect(diffTunableParams(live, { linkDistance: 40 })).toBeNull()
  })

  it('still tunes a present key, and reports nothing when nothing moved (setParams reheats)', () => {
    const live: ForceParams = { ...DEFAULT_PARAMS, linkDistance: 40 }
    // A fresh literal with the same values is not a change — the whole reason this is a value diff.
    expect(diffTunableParams(live, { linkDistance: 40 })).toBeNull()
    // The schema/data link-distance switch, which is a real change and only that.
    expect(apply(live, { linkDistance: 150 })).toEqual({ linkDistance: 150 })
    expect(live.linkDistance).toBe(150)
    expect(diffTunableParams(live, { linkDistance: 150 })).toBeNull()
  })

  it('keeps a legitimate zero, and resets to one', () => {
    const live: ForceParams = { ...DEFAULT_PARAMS, linkDistance: 40 }
    expect(apply(live, { linkDistance: 40, charge: 0 })).toEqual({ charge: 0 })
    expect(live.charge).toBe(0)                            // `??`, not `||`
    expect(apply(live, { linkDistance: 40 })).toEqual({ charge: DEFAULT_PARAMS.charge })
    // alphaTarget's default IS 0, so a prop that never mentions it never moves it.
    expect(diffTunableParams(live, { linkDistance: 40 })).toBeNull()
    expect(live.alphaTarget).toBe(0)
  })

  it('treats no params at all as "the defaults", not as "whatever is there now"', () => {
    const live: ForceParams = { ...DEFAULT_PARAMS, ...ANTIGRAVITY_LAYOUT_PARAMS }
    expect(apply(live, undefined)).not.toBeNull()
    expect(live.charge).toBe(DEFAULT_PARAMS.charge)
    expect(live.collideRadius).toBeUndefined()
  })
})

// THE ORDERING FIX. A mode toggle changes `params` and `graphInput` in the SAME commit, and which of
// the two effects runs first decides what the new kernel starts from. The hook now folds the diff into
// the live params IMMEDIATELY BEFORE the build (foldTunableParams), which is exactly the sequence
// asserted below — the hook itself is two effects over these two functions.
describe('the tunable diff is folded BEFORE the build, not tuned in after it', () => {
  /** The app's params on the commit that ENTERS antigravity mode. */
  const inMode = () => ({ linkDistance: 40, ...ANTIGRAVITY_LAYOUT_PARAMS })

  it('inits the entry kernel IN-MODE, at the plan\'s alpha, with no reheat left to do', () => {
    const live: ForceParams = { ...DEFAULT_PARAMS, linkDistance: 40 }
    const slots = createKernelSlots()
    const k = new StubKernel()

    // 1. the pre-build fold (the build effect's first two lines)
    expect(foldTunableParams(live, inMode())).toBe(true)
    // 2. the build, from the same live object, with the mode's warm-start plan
    build(slots, k, { params: live, offeredPlan: plan([], 0.3) })

    // THE KERNEL STARTED IN-MODE: charge softened, collision on, gesture-tail alpha decay…
    expect(k.initParams[0].charge).toBe(ANTIGRAVITY_LAYOUT_PARAMS.charge)
    expect(k.initParams[0].collideRadius).toBe(ANTIGRAVITY_LAYOUT_PARAMS.collideRadius)
    expect(k.initParams[0].alphaDecay).toBe(ANTIGRAVITY_LAYOUT_PARAMS.alphaDecay)
    // …AND at the plan's own alpha, calm, not reheated to a full 1.
    expect(k.log[0]).toBe('init:alpha=0.3')
    // 3. the live-tuning effect, which runs after: it finds NOTHING, so `setParams` — and the
    //    reheatAlpha() inside it that used to slam the entry to alpha 1.0 — never happens.
    expect(diffTunableParams(live, inMode())).toBeNull()
  })

  it('inits the EXIT kernel from the ladder\'s own parameters — the wasm charge leak', () => {
    // The leak: WasmKernel implements no setParams at all, so on the wasm path a mode's parameters
    // could only ever be un-done by the next init(). Building first and tuning after meant the exit
    // kernel init()ed holding charge −10 and never heard about the reset.
    const live: ForceParams = { ...DEFAULT_PARAMS, linkDistance: 40 }
    foldTunableParams(live, inMode())
    const slots = createKernelSlots()
    build(slots, new StubKernel(), { params: live })

    const exitKernel = new StubKernel()
    expect(foldTunableParams(live, { linkDistance: 40 })).toBe(true)
    build(slots, exitKernel, { params: live })
    expect(exitKernel.initParams[0].charge).toBe(DEFAULT_PARAMS.charge)
    expect(exitKernel.initParams[0].collideRadius).toBeUndefined()
    expect(exitKernel.initParams[0].alphaDecay).toBe(DEFAULT_PARAMS.alphaDecay)
  })

  it('is a no-op on a rebuild that changes no parameter', () => {
    const live: ForceParams = { ...DEFAULT_PARAMS, linkDistance: 40 }
    expect(foldTunableParams(live, { linkDistance: 40 })).toBe(false)
    expect(live).toEqual({ ...DEFAULT_PARAMS, linkDistance: 40 })
  })
})
