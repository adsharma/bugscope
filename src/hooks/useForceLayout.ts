import { useEffect, useMemo, useState } from 'react'
import type { RefObject } from 'react'
import { useLatest } from './useLatest.ts'
import { BarnesHutKernel } from '../lib/sage/force/backends/ts/barnesHut.ts'
import { WasmKernel } from '../lib/sage/force/backends/wasm/index.ts'
import { buildIndex } from '../lib/sage/force/core/graph.ts'
import type { ForceKernel, ForceParams, GraphInput } from '../lib/sage/force/core/types.ts'
import type { MutablePosition } from '../lib/forceSeam.ts'
import {
  chooseKernelBackend, detectKernelSupport, normalizeKernelBackendOverride,
  KERNEL_BACKEND_OVERRIDE_KEY, type KernelBackend,
} from '../lib/kernelBackend.ts'

// useForceLayout — the React port of @sage/force's `useForce` (packages/force/src/useForce.ts),
// minus Vue and minus the scheduler. It owns exactly one ForceKernel and hands back an
// IMPERATIVE handle; it drives no React state and therefore never re-renders its caller.
// The frame loop lives in the consumer (GraphView), which is what lets a later phase
// splice a transition step between `tick()` and the position write.
//
// WHICH KERNEL. Two backends now (src/lib/kernelBackend.ts owns the choice): the vendored
// main-thread BarnesHutKernel, and WasmKernel — the Rust solver in a module worker — above a node
// threshold. The difference the rest of this file has to absorb is that the wasm kernel is ASYNC
// on BOTH ends:
//   * it does not EXIST for tens of milliseconds after the build effect runs (worker spawn + wasm
//     compile). Until it does, `readPositions()` returns null and `isSettled()` reads true, which
//     is exactly the "no kernel yet" state every consumer guard was already written for. The
//     picture simply does not move for that beat — there is nothing to interpolate FROM, so there
//     is nothing to hide.
//   * its `step()` is a round-trip, so the positions a frame reads are the previous step's. One
//     frame of latency, uniformly, on every reader (see `tick`).
// Both were anticipated: the `busy` guard and the `buildToken` below have carried the async case
// since this file was written against a synchronous backend, and this is where they earn it.
//
// The two guards are ported verbatim in spirit from useForce.ts:66-86 / 106-131:
//   * `busy`       — an async backend's step is still in flight; a re-entrant tick is dropped
//                    rather than double-stepped. Only the tick that still owns the CURRENT
//                    kernel clears it; a rebuild that disposed the kernel mid-step owns the
//                    reset instead (otherwise a never-resolving step freezes the next sim).
//   * `buildToken` — monotonic build id. A build that has been superseded (a newer graph, or
//                    React StrictMode's double-invoked mount effect) disposes its kernel and
//                    walks away instead of publishing it.
//
// The dense-index contract (the thing that breaks ports): `buildIndex` orders nodes by LEXICAL
// SORT of the id strings, NOT insertion order. Every array crossing this seam — `positions()`
// in, `pin(index)` out — is in that dense order, so `ids[i]` / `indexOf(id)` is the ONLY legal
// way to associate a kernel slot with a graph node.

// d3-ish defaults, copied from useForce.ts:15-19 so this port cools identically to the demo.
// center=[0,0]: the renderer frames the sim, this just anchors it.
export const DEFAULT_PARAMS: ForceParams = {
  charge: -30, linkDistance: 30, linkStrength: 1,
  center: [0, 0], centerStrength: 0.05, velocityDecay: 0.4, dt: 1, theta: 0.9,
  alpha: 1, alphaDecay: 0.0228, alphaMin: 0.001, alphaTarget: 0,
}

/**
 * WHERE THE INCOMING LAYOUT STARTS. Without one of these a rebuilt kernel starts every body on the
 * Halton lattice, which is right for the first picture of a world and a teleport for every other
 * swap (lib/warmSeed.ts has the measurements). A plan says: start THESE bodies HERE, with THIS much
 * energy — survivors at the coordinates they are being drawn at, newborns on a small ring around
 * their true parent. Bodies the plan does not name keep their Halton slot.
 *
 * `input` is the plan's OWNER, and the reason the ref is never cleared on consumption: a plan is
 * applied only to the kernel built for that exact GraphInput object, so a plan left behind by a
 * commit whose kernel never got built cannot leak into the next graph's layout.
 */
export interface SeedPlan {
  input: GraphInput
  positions: ReadonlyMap<string, MutablePosition>
  /** Initial alpha for this build, replacing the params' own. Omitted ⇒ the caller's alpha. */
  alpha?: number
  /**
   * Parameters that belong to the KERNEL rather than to the plan's energy — the per-node array
   * channels (`collideMul`, `chargeMul`, `radial`, `nodeS`) antigravity mode drives.
   *
   * WHY THEY RIDE THE PLAN AND NOT `options.params`. Those channels are DENSE — indexed by the
   * build's own lexical slot order — so they are only meaningful for one specific GraphInput, which
   * is exactly the identity the plan already carries. Handing them through `params` would mean a
   * reactive value whose length can disagree with the kernel it lands on; handing them here means
   * they are applied to the kernel they were sized for or not at all.
   *
   * They are written into the LIVE params object (see `applyPlanParams`) rather than only into the
   * init copy, so the kernel keeps reading them for its whole life and a later rebuild inherits
   * them. A key whose value is `undefined` is DELETED — that is how a caller leaving antigravity
   * mode restores the un-multiplied forms exactly (the kernel's byte-identical reduction is
   * "absent", not "present and 1").
   */
  params?: Partial<ForceParams>
}

export interface UseForceLayoutOptions {
  /**
   * The graph to lay out, or null for "nothing to do". IDENTITY is the rebuild trigger — pass a
   * memoized object, since a fresh object every render would rebuild the kernel every render.
   */
  graphInput: GraphInput | null
  /**
   * Force parameters, merged over DEFAULT_PARAMS. Identity is NOT the trigger (a fresh literal
   * each render is fine): the effect compares the merged params field by field and only calls
   * `setParams` — which reheats alpha — when a value actually changed.
   *
   * IT IS THE WHOLE TRUTH, every render: a tunable key that DISAPPEARS from this object is reset to
   * its DEFAULT_PARAMS value, not left at whatever the last render set it to (see
   * `diffTunableParams`). That is what makes a temporary parameter set — antigravity mode's — a
   * temporary one.
   */
  params?: Partial<ForceParams>
  /** Deterministic Halton/PCG seed. A change rebuilds. Defaults to 1 (useForce's default). */
  seed?: number
  /**
   * Where the NEXT kernel should start (see SeedPlan). Read — never written, never cleared — by the
   * build effect below.
   *
   * THE ORDERING THIS RELIES ON: the consumer writes the plan from a LAYOUT effect, and React runs
   * every layout effect of a commit before any passive effect of that same commit. The build effect
   * here is passive, so a plan written for the graph this commit produced is always already in the
   * ref by the time the kernel for it is built — in the same commit, with no extra frame and no
   * intermediate paint of an unseeded layout.
   */
  seedPlanRef?: RefObject<SeedPlan | null>
  /**
   * Called when a kernel becomes available ASYNCHRONOUSLY — i.e. only ever on the wasm path, and
   * only after the build effect that started it has already returned.
   *
   * Why it exists: the consumer's own mount effects (GraphView's seed-and-start effect) run right
   * after this hook's build effect and bail on `readPositions() === null`. On the synchronous path
   * that never happens — the kernel is published inside the build effect, before the consumer's
   * effect runs — so the seed effect writes the first positions and wakes the rAF loop as it always
   * has, and this callback is DELIBERATELY not fired: nothing changed, and firing it would cost
   * every ts-bh graph swap an extra render.
   *
   * On the wasm path the kernel lands after that effect has already bailed, and the loop it would
   * have woken is parked. Something has to say "now" — this is it. Fire a state bump from it and
   * re-run the seed effect; it costs exactly one extra render per async build.
   */
  onReady?: () => void
  /**
   * Force a backend for this build, ahead of the size threshold AND of the human's QA globals.
   *
   * The one production caller is ANTIGRAVITY MODE, and it is not a preference: `applyCollision` and
   * `applyRadial` — the two forces the whole mode is made of — are CPU-ONLY (the documented
   * ts-naive/ts-bh boundary in core/types.ts; the wasm worker's Rust Sim implements neither). A mode
   * whose forces the chosen backend does not run would silently draw a graph with no rings in it, so
   * the mode names its backend rather than hoping the graph stays under the threshold.
   *
   * A change rebuilds the kernel, like `graphInput` and `seed`.
   */
  backendOverride?: KernelBackend
  /**
   * Kernel factory, for tests. Production leaves it undefined and gets the real backends.
   *
   * This is the seam the async-path tests drive: node has no `Worker`, so `chooseKernelBackend`
   * can never pick wasm there, and the only way to exercise the async contract (a build that
   * publishes on a later microtask, buildToken orphaning, dispose-on-unmount) is to hand the hook a
   * stub kernel whose `init` returns a promise.
   */
  createKernel?: (backend: KernelBackend) => ForceKernel
}

export interface ForceLayoutHandle {
  /**
   * Dense kernel index -> node id, lexically sorted (see buildIndex). REPLACED on every rebuild,
   * so read it at effect/frame time and never cache it across a graph change. Do not mutate.
   */
  ids: string[]
  /** Node id -> dense kernel index, or -1 when the id is not in the current graph. */
  indexOf(id: string): number
  /** Interleaved [x0,y0,x1,y1,...] in DENSE order, or null before the first build. */
  readPositions(): Float32Array | null
  /** Advance one fixed-dt step. Returns whether the step actually moved anything. */
  tick(): boolean
  /** True once alpha has cooled below alphaMin (or when there is no kernel at all). */
  isSettled(): boolean
  /** Re-warm alpha to 1 without rebuilding, so a settled layout re-settles. */
  reheat(): void
  /**
   * WAKE A PARKED SIM to an ABSOLUTE alpha, without reheating to 1 and without moving anything.
   *
   * `seedPositions(positions(), { alpha })` — the kernel's own positions handed straight back, which
   * is a no-op on every coordinate by construction, plus the one thing this exists for: alpha set
   * absolutely. `setParams` cannot express it (it reheats to 1 — a settled picture would reshuffle),
   * and `setAlphaTarget` cannot either (a sim already below alphaMin is PARKED: it reports settled
   * and its step loop breaks before it ever reads the target, so nothing would restart it).
   *
   * ZEROED VELOCITIES ARE THE PRICE. `seedPositions` zeroes every velocity — harmless on a parked
   * sim (they are already ~0) and a visible stutter on a moving one, so the intended call site is
   * "the gesture started and the layout is settled". Callers with a live layout should use
   * `setAlphaTarget` alone. Returns false when there is no kernel, or a backend without the optional
   * bulk seed (webgl/webgpu/the Q16 twin).
   */
  wake(alpha: number): boolean
  /** Live parameter tuning. Reheats alpha inside the kernel (BarnesHutKernel.setParams). */
  setParams(partial: Partial<ForceParams>): void
  /**
   * Pin a node to world coordinates (drag). Returns false for an unknown id — which is how a drag
   * on a transition ghost is rejected, since a ghost is not in the kernel at all.
   *
   * `reheat` defaults to true (re-warm alpha to 1, the kernel's historical behaviour). A drag
   * passes false for every move after the first: re-pinning the same node at a new pointer
   * position is a position update, and reheating on each one holds the sim at maximum energy for
   * the whole gesture. See DRAG_ALPHA_TARGET in lib/dragState.ts for the d3 shape this is half of.
   */
  pin(id: string, x: number, y: number, reheat?: boolean): boolean
  /** Release a pin. `reheat` defaults to true. Returns false for an unknown id. */
  unpin(id: string, reheat?: boolean): boolean
  /**
   * The value alpha decays TOWARD (d3's simulation.alphaTarget), set WITHOUT a reheat. Deliberately
   * NOT written into the live params object: this is transient drag energy, and a kernel rebuilt
   * mid-drag must start from the caller's real parameters and be able to settle.
   */
  setAlphaTarget(target: number): void
}

// Fields we compare to decide whether a param change is real. Scalars only: the array/object
// members of ForceParams (chargeMul, forceTarget, radial, ...) are not used by this app, and
// comparing them by identity would reheat on every render.
const TUNABLE_KEYS = [
  'charge', 'linkDistance', 'linkStrength', 'centerStrength', 'collideRadius',
  'velocityDecay', 'dt', 'theta', 'alphaDecay', 'alphaMin', 'alphaTarget',
] as const

type TunableKey = typeof TUNABLE_KEYS[number]

/**
 * WHAT THE LIVE PARAMS OWE THE PROP, key by key.
 *
 * `liveParams` is created once per mount and MUTATED in place, so it is the accumulated history of
 * every tuning this mount has applied — and the prop is the whole truth about what the caller wants
 * right now. That makes AN ABSENT TUNABLE KEY A RESET, not a silence: the diff compares the live
 * value against `params[key] ?? DEFAULT_PARAMS[key]`, so a key the caller has stopped sending goes
 * back to the default it would have had if the caller had never sent it.
 *
 * That is not hygiene, it is the mode-toggle contract. Antigravity rides exactly this channel
 * (mode.ts ANTIGRAVITY_LAYOUT_PARAMS: alphaDecay/charge/collideRadius merged over the app's own
 * params for as long as the mode is live). An assign-only diff would leave `collideRadius: 10`
 * behind on exit — and `collideRadius` is the key that turns collision ON for the whole picture
 * (core/forces.ts applyCollision early-returns only while both it and `collideMul` are absent), so
 * one visit to the mode would silently change the physics of every later ladder picture.
 *
 * `collideRadius` has no DEFAULT_PARAMS entry, which is the point: its reset target is `undefined`,
 * assigned rather than deleted — `Object.assign` leaves the key present holding undefined, and every
 * reader (`!rad`, `rad ?? 0`, the wasm bridge's own optional handling) treats that exactly as absent.
 *
 * Returns null when nothing moved, so the caller can skip `setParams` — which re-warms alpha to 1,
 * i.e. a spurious diff is a visible reheat of a settled picture on every render.
 */
export function diffTunableParams(
  live: ForceParams,
  params: Partial<ForceParams> | undefined,
): Partial<ForceParams> | null {
  const changed: Partial<ForceParams> = {}
  let any = false
  for (const key of TUNABLE_KEYS) {
    // `??` and not `||`: a legitimate 0 (alphaTarget, charge) must survive as itself.
    const target: ForceParams[TunableKey] = params?.[key] ?? DEFAULT_PARAMS[key]
    if (target === live[key]) continue
    // Union-keyed write: TS collapses `Partial<ForceParams>[TunableKey]` to `never` on the write
    // side. `target` is a ForceParams[key] by construction — the cast is a limitation of the
    // indexed write, not a real widening.
    ;(changed as Record<string, unknown>)[key] = target
    any = true
  }
  return any ? changed : null
}

/**
 * FOLD THE CALLER'S TUNABLE DIFF INTO THE LIVE PARAMS, with no kernel involved.
 *
 * The pre-build step, and the whole of F8's ordering fix in one function so it can be driven directly
 * (the hook itself is two effects over this and `startKernelBuild`). `handle.setParams` cannot do this
 * job: it also calls the kernel's own `setParams`, which REHEATS ALPHA TO 1 — and at this moment there
 * is no kernel that matters anyway, only the params object the next `init()` is about to read.
 *
 * Returns whether anything moved, so a caller can say so in a log.
 */
export function foldTunableParams(live: ForceParams, params: Partial<ForceParams> | undefined): boolean {
  const changed = diffTunableParams(live, params)
  if (!changed) return false
  Object.assign(live, changed)
  return true
}

/**
 * APPLY THE WARM START to a freshly built kernel.
 *
 * The plan names SOME bodies (survivors and newborns); everything it does not name keeps the
 * deterministic Halton slot `init` gave it. So the buffer handed to the kernel starts as the
 * kernel's OWN current positions — copied, never the live array — and the plan is painted over it
 * by dense index.
 *
 * ONE CALL, and it is the seam K1 upstreamed for exactly this: `seedPositions` writes every x/y,
 * zeroes every velocity, sets alpha absolutely when asked, and never reheats. On a just-built
 * kernel (all velocities already zero, no pins) it is bit-identical to the per-node
 * `pin(i,x,y,false); unpin(i,false)` pair this used to loop — including its idempotence, which is
 * what lets the plan stay in the ref after being applied: StrictMode builds twice from the same
 * plan and the second build produces exactly the same layout as the first.
 *
 * Across the worker boundary it is also the difference between one postMessage and one per node —
 * at 50k bodies, one transferred buffer instead of 100,000 messages.
 *
 * The per-node loop survives as the documented FALLBACK for a backend that does not implement the
 * optional method (the contract keeps it optional; webgl/webgpu/the Q16 twin do not have it).
 */
export function applySeedPlan(k: ForceKernel, plan: SeedPlan): void {
  if (k.seedPositions) {
    const buffer = k.positions().slice()          // a copy: never hand the kernel its own array back
    for (const [id, position] of plan.positions) {
      const index = k.indexOf(id)
      if (index < 0) continue
      buffer[2 * index] = position.x
      buffer[2 * index + 1] = position.y
    }
    // `alpha` is passed even though `initParams` already carried it into init(): the two agree by
    // construction, and stating it here is what makes the seed's energy explicit at the seam that
    // owns it — and correct for a backend whose init ignored the field.
    k.seedPositions(buffer, plan.alpha !== undefined ? { alpha: plan.alpha } : undefined)
    return
  }
  for (const [id, position] of plan.positions) {
    const index = k.indexOf(id)
    if (index < 0) continue
    k.pin(index, position.x, position.y, false)
    k.unpin(index, false)
  }
}

/**
 * Fold a plan's kernel parameters into the LIVE params object, in place.
 *
 * `undefined` means DELETE, not "assign undefined": every array channel in ForceParams documents its
 * absent case as the byte-identical reduction to the un-multiplied force, and the check the forces
 * make is a truthiness one (`const cm = p.collideMul`), so either spelling behaves the same today.
 * Deleting is what keeps that from being a coincidence — the object a non-antigravity kernel is built
 * from has no such key at all, exactly as it did before the mode existed.
 *
 * Exported for the test that pins both halves.
 */
export function applyPlanParams(target: ForceParams, patch: Partial<ForceParams>): void {
  const bag = target as unknown as Record<string, unknown>
  for (const key of Object.keys(patch)) {
    const value = (patch as Record<string, unknown>)[key]
    if (value === undefined) delete bag[key]
    else bag[key] = value
  }
}

/**
 * THE MUTABLE STATE the build routine and the handle share.
 *
 * These were four separate refs. They are one object because the build routine below — the part
 * with the async contract worth proving (token orphaning, seed-after-init, dispose-on-unmount) —
 * is then a plain function that can be driven from a node test with a stub kernel, instead of
 * something reachable only through a React renderer this project has no test infrastructure for.
 * Refs are just React's spelling of exactly this object.
 */
export interface KernelSlots {
  /** The published kernel, or null before the first build / while an async one is still coming. */
  kernel: ForceKernel | null
  /** Dense kernel index -> node id, replaced wholesale on each publish. */
  ids: string[]
  /** An async step is in flight; a re-entrant tick is dropped rather than double-stepped. */
  busy: boolean
  /** Monotonic build id. A build whose token is stale has been superseded and must not publish. */
  token: number
}

export function createKernelSlots(): KernelSlots {
  return { kernel: null, ids: [], busy: false, token: 0 }
}

export interface KernelBuildInput {
  graphInput: GraphInput | null
  /** The live merged params object — read for init, never copied into the kernel wholesale. */
  params: ForceParams
  seed: number
  /** The plan the consumer left behind, UNFILTERED: the graph-identity check happens here. */
  offeredPlan: SeedPlan | null
  /** Force a backend, ahead of the size threshold and of the QA globals (see the option). */
  backendOverride?: KernelBackend
  /** Test seam; production omits it and gets the real backends. */
  createKernel?: (backend: KernelBackend) => ForceKernel
  /** Fired only when the kernel is published from a LATER microtask (see options.onReady). */
  onAsyncReady?: () => void
}

/**
 * Build (or rebuild) the kernel into `slots`, returning the teardown.
 *
 * This is the whole lifecycle in one place, and every line of it is about the same hazard: a wasm
 * build resolves tens of milliseconds after this function returns, and in that window the graph can
 * change, the component can unmount, or StrictMode can mount a second copy. Two independent signals
 * cover it — the `token` (a newer build already started) and `superseded` (this build's own teardown
 * ran) — and a kernel that trips either is DISPOSED rather than published, which for WasmKernel
 * terminates the worker. That is the no-leak guarantee, and it is why the teardown is safe to call
 * at any point in the build.
 */
export function startKernelBuild(slots: KernelSlots, input: KernelBuildInput): () => void {
  const { graphInput, params, seed, offeredPlan, backendOverride, createKernel, onAsyncReady } = input

  const token = ++slots.token
  slots.busy = false                              // drop the guard from the kernel being torn down
  slots.kernel?.dispose()
  slots.kernel = null
  slots.ids = []

  if (!graphInput) return () => {}

  // The warm start, if the consumer left one for THIS graph. The identity check is the whole
  // safety story (see SeedPlan): a plan for any other input is not a plan for this kernel.
  const plan = offeredPlan && offeredPlan.input === graphInput ? offeredPlan : null
  if (import.meta.env.DEV && offeredPlan && !plan) {
    // Not fatal — the kernel just starts cold — but it means the layout effect that writes the
    // plan and the passive effect that consumes it have come out of step, which is exactly the
    // ordering assumption this seam is built on.
    console.debug('[useForceLayout] seed plan does not match the graph being built', {
      planNodes: offeredPlan.positions.size,
      graphNodes: graphInput.nodes.length,
    })
  }

  // THE PLAN'S KERNEL PARAMETERS, applied to the LIVE params object BEFORE init reads it (see
  // SeedPlan.params). Dense per-node channels are only meaningful for the graph they were sized for,
  // which is precisely the identity check above, so this is the one place they can be applied
  // safely — and it is before `initParams` below, so the init copy carries them too.
  if (plan?.params) applyPlanParams(params, plan.params)

  // Superseded by THIS build's own teardown (unmount, or a rebuild about to start). The token
  // covers the other direction — a newer build that already started — so between them a late
  // publish() can never install a kernel the component has moved on from.
  let superseded = false

  // WHICH BACKEND — decided per build, from the size of the graph about to be laid out (see
  // src/lib/kernelBackend.ts). The QA override is read HERE, at build time, so a human can set
  // `globalThis.KERNEL_BACKEND_OVERRIDE = 'wasm'` in the console and have the very next database
  // switch honour it, with no reload.
  //
  // A CALLER'S `backendOverride` OUTRANKS THE HUMAN'S. It is not a preference — it is a caller saying
  // "the forces I need only exist on this backend" (antigravity's CPU-only collision + radial), and a
  // console flag that could turn those forces off would turn the mode into a wrong picture rather
  // than a slow one. The globals still govern every other build, untouched.
  const backend = chooseKernelBackend({
    nodeCount: graphInput.nodes.length,
    ...detectKernelSupport(),
    override: backendOverride ?? normalizeKernelBackendOverride(
      (globalThis as Record<string, unknown>)[KERNEL_BACKEND_OVERRIDE_KEY]
      ?? import.meta.env.VITE_KERNEL_BACKEND_OVERRIDE,
    ),
  })

  const k = createKernel
    ? createKernel(backend)
    : backend === 'wasm' ? new WasmKernel() : new BarnesHutKernel()
  // init() is synchronous for BarnesHutKernel and a promise for WasmKernel (worker spawn + wasm
  // compile + the init round-trip); the token check is what makes the async case safe.
  //
  // The alpha override has to ride the params COPY handed to init(): the kernel reads
  // `params.alpha` exactly once, there (barnesHut.ts init), and every other way in — setParams —
  // reheats to a full 1, which is the opposite of what a warm start is asking for. The copy is
  // discardable: `handle.setParams` writes through to both objects, and alpha is never read from
  // it again.
  const initParams = plan?.alpha !== undefined ? { ...params, alpha: plan.alpha } : params
  const pending: unknown = k.init(graphInput, initParams, seed)
  const publish = () => {
    // THE STALE-ASYNC GUARD, finally load-bearing (see the essay above).
    if (superseded || token !== slots.token) { k.dispose(); return }
    // `ids` is derived from the SAME deterministic buildIndex the kernel used internally, which
    // is why dense index i and ids[i] agree without the kernel exposing its own id array.
    slots.ids = buildIndex(graphInput).ids
    slots.kernel = k
    // SEED AFTER INIT, always — the kernel has to exist before it can be told where to start, and
    // on the async path that is a later microtask than the one this build began on.
    if (plan) applySeedPlan(k, plan)
    // Only the async path notifies (see UseForceLayoutOptions.onReady): on the synchronous path
    // the consumer's own effects have not run yet and will find the kernel waiting for them.
    if (pending instanceof Promise) onAsyncReady?.()
  }
  if (pending instanceof Promise) pending.then(publish)
  else publish()

  return () => {
    superseded = true                             // a late publish() now no-ops
    if (slots.kernel === k) {
      slots.kernel = null
      slots.ids = []
    }
    k.dispose()                                   // WasmKernel: terminates the worker
    slots.busy = false
  }
}

/**
 * THE IMPERATIVE HANDLE, built over the slots.
 *
 * Extracted from the hook for the same reason the build routine was: this is where the async
 * contract is actually consumed (the `busy` guard, the promise branch in `tick`), and a node test
 * driving a stub kernel through it proves more than a comment does. `params` is the LIVE merged
 * params object — mutated in place by `setParams`, never replaced — so a later rebuild inherits
 * every accumulated tweak.
 */
export function createLayoutHandle(slots: KernelSlots, params: ForceParams): ForceLayoutHandle {
  return {
    // A getter, not a snapshot: a publish swaps `slots.ids`, and a frame callback holding this
    // handle must see the new array rather than the one from the previous graph.
    get ids() { return slots.ids },

    indexOf(id) {
      return slots.kernel ? slots.kernel.indexOf(id) : -1
    },

    readPositions() {
      return slots.kernel ? slots.kernel.positions() : null
    },

    tick() {
      const k = slots.kernel
      if (!k) return false
      // A step is still in flight (async backend only — a synchronous step clears `busy` before
      // tick returns, so this branch is dead for ts-bh). Do NOT double-step; but do NOT report
      // "nothing moved" either, or the frame loop can park on top of a reply that has not landed
      // and freeze the picture one step short. The kernel's own alpha mirror is the honest answer
      // to "is this sim still advancing".
      if (slots.busy) return !k.isSettled
      if (k.isSettled) return false
      slots.busy = true
      // BarnesHutKernel.step is synchronous and returns void; WasmKernel's is a worker round-trip
      // and returns a promise. ForceKernel allows both.
      const result: unknown = k.step(1)
      if (result instanceof Promise) {
        // Only the tick that still owns the CURRENT kernel clears the guard; a rebuild that
        // disposed this kernel mid-step owns the reset instead (otherwise a never-resolving step
        // — which is exactly what a terminated worker leaves behind — would freeze the next sim).
        const clear = () => { if (k === slots.kernel) slots.busy = false }
        result.then(clear, clear)
        // ONE FRAME OF LATENCY, and it is the whole async story in one line: the positions this
        // frame is about to read are the PREVIOUS step's, because this step's reply is still
        // crossing the worker boundary. Every consumer already honours a <=1-frame contract — band
        // centroids, transition ghosts and the bbox all derive from `readPositions()` — so they are
        // uniformly one step stale rather than inconsistent with each other.
        //
        // `!k.isSettled` and not `false`: WasmKernel advances its CPU-side alpha mirror
        // SYNCHRONOUSLY inside step() (before the await), so by here it already knows whether the
        // sim is still hot. Reporting that is what lets the caller's park test work identically for
        // both backends — and what stops the loop parking on a reply still in flight.
        return !k.isSettled
      }
      if (k === slots.kernel) slots.busy = false
      // step() flips isSettled at the TOP of its loop and breaks WITHOUT integrating, so the step
      // that trips the threshold moved nothing — report it as "did not advance" and let the caller
      // park on this frame instead of burning another one.
      return !k.isSettled
    },

    isSettled() {
      const k = slots.kernel
      return !k || k.isSettled
    },

    reheat() {
      // The kernel has no public reheat; setParams({}) re-warms alpha to 1 via reheatAlpha() and
      // Object.assign of an empty partial leaves every field intact. OPTIONAL on the contract:
      // WasmKernel omits setParams entirely (params are baked into the worker's Rust Sim at
      // fg_init), so on that backend a reheat is a no-op until a live `fg_set_params` exists.
      slots.kernel?.setParams?.({})
    },

    wake(alpha) {
      const k = slots.kernel
      if (!k?.seedPositions) return false
      // `positions()` is a COPY on every backend that implements it this way (barnesHut builds an
      // interleaved out-array per call), so this never hands the kernel its own live buffer; and even
      // if it did, writing each coordinate onto itself is the identity.
      k.seedPositions(k.positions(), { alpha })
      return true
    },

    setParams(partial) {
      Object.assign(params, partial)
      slots.kernel?.setParams?.(partial)          // re-warms alpha inside the kernel
    },

    pin(id, x, y, reheat = true) {
      const k = slots.kernel
      if (!k) return false
      const i = k.indexOf(id)
      if (i < 0) return false
      k.pin(i, x, y, reheat)                      // reheats unless told otherwise
      return true
    },

    unpin(id, reheat = true) {
      const k = slots.kernel
      if (!k) return false
      const i = k.indexOf(id)
      if (i < 0) return false
      k.unpin(i, reheat)                          // reheats unless told otherwise
      return true
    },

    setAlphaTarget(target) {
      // Optional on the ForceKernel contract (a backend with baked-in params cannot honour it);
      // a backend without it simply keeps decaying toward its build-time target.
      slots.kernel?.setAlphaTarget?.(target)
    },
  }
}

export function useForceLayout({
  graphInput, params, seed = 1, seedPlanRef, onReady, backendOverride, createKernel,
}: UseForceLayoutOptions): ForceLayoutHandle {
  // CREATED ONCE, for the component's whole lifetime — `useState` with a lazy initializer rather
  // than `useRef`, because both objects are read inside `useMemo`/`useEffect` bodies and reading a
  // ref's `.current` from a render-phase closure is exactly what react-hooks/refs (rightly) rejects.
  // Neither is ever set: the state slot is a stable identity, and both objects are MUTATED in place.
  const [slots] = useState(createKernelSlots)
  // The live merged params object. Mutated in place (like useForce's `params`) so a later
  // rebuild inherits every accumulated tweak.
  const [liveParams] = useState<ForceParams>(() => ({ ...DEFAULT_PARAMS, ...params }))

  // Mirrored (useLatest writes from an effect declared BEFORE the build effect, so it is current
  // by the time the build effect of the same commit runs) so neither callback's identity can
  // rebuild the kernel. A consumer passing a fresh arrow every render must not tear down a worker.
  const onReadyRef = useLatest(onReady)
  const createKernelRef = useLatest(createKernel)
  // The params, mirrored for the BUILD effect (see the folding step inside it). Same ordering
  // guarantee as the two above: useLatest's write is an effect declared before the build effect, so it
  // is current by the time a rebuild in this commit runs. It cannot be a dependency of the build
  // effect — `params` is a fresh literal every render and would rebuild the kernel every render.
  const paramsRef = useLatest(params)

  // One handle object for the component's whole lifetime: the consumer registers a rAF callback
  // that closes over it, and that callback must keep seeing the current kernel after a rebuild.
  // Every member reaches through the slots object, so a rebuild is invisible to the holder.
  const handle = useMemo(() => createLayoutHandle(slots, liveParams), [slots, liveParams])

  // Build / rebuild. Runs on graphInput identity change and on seed change. StrictMode mounts this
  // twice; the cleanup bumps the build token so the first kernel is disposed and never published.
  // The whole body lives in startKernelBuild (above) so the lifecycle it implements can be proved
  // in a node test without a React renderer.
  useEffect(() => {
    // THE TUNABLE DIFF, FOLDED IN BEFORE THE BUILD — the ordering fix, and the reason this is not
    // left to the live-tuning effect below.
    //
    // A mode toggle changes `params` and `graphInput` in the SAME commit. The build effect used to run
    // first, so the new kernel `init()`ed from the OLD parameters and the tuning effect then noticed
    // the difference and called `setParams` — which reheats alpha to a full 1 inside the kernel. The
    // visible result was that entering antigravity mode, whose seed plan asks for alpha 0.3, always
    // opened at alpha 1.0: the calm entry the plan describes was overwritten a microtask later. The
    // same ordering leaked in the other direction on the wasm path, where `setParams` is not
    // implemented at all — the mode's `charge: -10` simply stayed in the live object on exit.
    //
    // Applied by hand rather than through `handle.setParams`, because there IS no kernel yet: this is
    // the one moment where the live params object is the only thing that matters and touching a kernel
    // would be touching the one that is about to be disposed. The effect below still owns every change
    // that arrives WITHOUT a rebuild.
    foldTunableParams(liveParams, paramsRef.current)
    return startKernelBuild(slots, {
      graphInput,
      params: liveParams,
      seed,
      offeredPlan: seedPlanRef?.current ?? null,
      backendOverride,
      createKernel: createKernelRef.current,
      onAsyncReady: () => onReadyRef.current?.(),
    })
  },
  // The three ref mirrors are stable for the component's lifetime and are listed only to satisfy
  // exhaustive-deps. None can trigger a rebuild. `backendOverride` genuinely does: entering or
  // leaving antigravity mode changes which forces exist, which is a new kernel.
  [graphInput, seed, seedPlanRef, backendOverride, onReadyRef, createKernelRef, paramsRef, slots, liveParams])

  // Live param tuning, for every change that arrives WITHOUT a rebuild. Field-wise comparison so a
  // fresh `params` literal each render does not reheat the sim; only a value that really moved calls
  // setParams (which re-warms alpha to 1). On a rebuild commit the diff above has already been folded
  // in, so this finds nothing and the plan's alpha survives.
  // The diff is `diffTunableParams` — pure, and the place the "absent key means DEFAULT, not
  // unchanged" rule is stated and tested (it is what un-does an antigravity mode exit).
  useEffect(() => {
    const changed = diffTunableParams(liveParams, params)
    if (changed) handle.setParams(changed)
  })

  return handle
}
