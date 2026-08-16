import { useEffect, useMemo, useRef } from 'react'
import type { RefObject } from 'react'
import { BarnesHutKernel } from '../lib/sage/force/backends/ts/barnesHut.ts'
import { buildIndex } from '../lib/sage/force/core/graph.ts'
import type { ForceKernel, ForceParams, GraphInput } from '../lib/sage/force/core/types.ts'
import type { MutablePosition } from '../lib/forceSeam.ts'

// useForceLayout — the React port of @sage/force's `useForce` (packages/force/src/useForce.ts),
// minus Vue and minus the scheduler. It owns exactly one BarnesHutKernel and hands back an
// IMPERATIVE handle; it drives no React state and therefore never re-renders its caller.
// The frame loop lives in the consumer (SigmaGraphView), which is what lets a later phase
// splice a transition step between `tick()` and the position write.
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
const DEFAULT_PARAMS: ForceParams = {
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

export function useForceLayout({ graphInput, params, seed = 1, seedPlanRef }: UseForceLayoutOptions): ForceLayoutHandle {
  const kernelRef = useRef<ForceKernel | null>(null)
  const busyRef = useRef(false)
  const buildTokenRef = useRef(0)
  // The live merged params object. Mutated in place (like useForce's `params`) so a later
  // rebuild inherits every accumulated tweak.
  const paramsRef = useRef<ForceParams>({ ...DEFAULT_PARAMS, ...params })

  const idsRef = useRef<string[]>([])

  // One handle object for the component's whole lifetime: the consumer registers a rAF callback
  // that closes over it, and that callback must keep seeing the current kernel after a rebuild.
  // Every member reaches through a ref, so even if React ever discarded this memo the fresh
  // handle would observe exactly the same state.
  const handle = useMemo<ForceLayoutHandle>(() => {
    return {
      // A getter, not a snapshot: the build effect swaps idsRef, and a frame callback holding
      // this handle must see the new array rather than the one from the previous graph.
      get ids() { return idsRef.current },

      indexOf(id) {
        return kernelRef.current ? kernelRef.current.indexOf(id) : -1
      },

      readPositions() {
        return kernelRef.current ? kernelRef.current.positions() : null
      },

      tick() {
        const k = kernelRef.current
        if (!k || busyRef.current) return false
        if (k.isSettled) return false
        busyRef.current = true
        // BarnesHutKernel.step is synchronous and returns void; ForceKernel allows a promise so
        // a future wasm/gpu backend drops in unchanged. Keep both paths.
        const result: unknown = k.step(1)
        if (result instanceof Promise) {
          const clear = () => { if (k === kernelRef.current) busyRef.current = false }
          result.then(clear, clear)
          return false                              // positions land on a later frame
        }
        if (k === kernelRef.current) busyRef.current = false
        // step() flips isSettled at the TOP of its loop and breaks WITHOUT integrating, so the
        // step that trips the threshold moved nothing — report it as "did not advance" and let
        // the caller park on this frame instead of burning another one.
        return !k.isSettled
      },

      isSettled() {
        const k = kernelRef.current
        return !k || k.isSettled
      },

      reheat() {
        // The kernel has no public reheat; setParams({}) re-warms alpha to 1 via reheatAlpha()
        // and Object.assign of an empty partial leaves every field intact.
        kernelRef.current?.setParams?.({})
      },

      setParams(partial) {
        Object.assign(paramsRef.current, partial)
        kernelRef.current?.setParams?.(partial)     // re-warms alpha inside the kernel
      },

      pin(id, x, y, reheat = true) {
        const k = kernelRef.current
        if (!k) return false
        const i = k.indexOf(id)
        if (i < 0) return false
        k.pin(i, x, y, reheat)                      // reheats unless told otherwise
        return true
      },

      unpin(id, reheat = true) {
        const k = kernelRef.current
        if (!k) return false
        const i = k.indexOf(id)
        if (i < 0) return false
        k.unpin(i, reheat)                          // reheats unless told otherwise
        return true
      },

      setAlphaTarget(target) {
        // Optional on the ForceKernel contract (a backend with baked-in params cannot honour it);
        // a backend without it simply keeps decaying toward its build-time target.
        kernelRef.current?.setAlphaTarget?.(target)
      },
    }
  }, [])

  // Build / rebuild. Runs on graphInput identity change and on seed change. StrictMode mounts
  // this twice; the cleanup bumps buildToken so the first kernel is disposed and never published.
  useEffect(() => {
    const token = ++buildTokenRef.current
    busyRef.current = false                         // drop the guard from the kernel being torn down
    kernelRef.current?.dispose()
    kernelRef.current = null
    idsRef.current = []

    if (!graphInput) return

    // The warm start, if the consumer left one for THIS graph. The identity check is the whole
    // safety story (see SeedPlan): a plan for any other input is not a plan for this kernel.
    const offered = seedPlanRef?.current ?? null
    const plan = offered && offered.input === graphInput ? offered : null
    if (import.meta.env.DEV && offered && !plan) {
      // Not fatal — the kernel just starts cold — but it means the layout effect that writes the
      // plan and the passive effect that consumes it have come out of step, which is exactly the
      // ordering assumption this seam is built on.
      console.debug('[useForceLayout] seed plan does not match the graph being built', {
        planNodes: offered.positions.size,
        graphNodes: graphInput.nodes.length,
      })
    }

    // Superseded by THIS effect's own cleanup (unmount, or a rebuild about to start). The token
    // covers the other direction — a newer build that already started — so between them a late
    // publish() can never install a kernel the component has moved on from.
    let superseded = false

    const k = new BarnesHutKernel()
    // init() is synchronous for this backend; the ForceKernel contract allows a promise, and the
    // token check is what makes the async case safe.
    //
    // The alpha override has to ride the params COPY handed to init(): the kernel reads
    // `params.alpha` exactly once, there (barnesHut.ts init), and every other way in — setParams —
    // reheats to a full 1, which is the opposite of what a warm start is asking for. The copy is
    // discardable: `handle.setParams` writes through to both objects, and alpha is never read from
    // it again.
    const initParams = plan?.alpha !== undefined ? { ...paramsRef.current, alpha: plan.alpha } : paramsRef.current
    const pending: unknown = k.init(graphInput, initParams, seed)
    const publish = () => {
      if (superseded || token !== buildTokenRef.current) { k.dispose(); return }
      // `ids` is derived from the SAME deterministic buildIndex the kernel used internally, which
      // is why dense index i and ids[i] agree without the kernel exposing its own id array.
      idsRef.current = buildIndex(graphInput).ids
      kernelRef.current = k
      if (!plan) return
      // pin-then-unpin is a complete, exact, zero-velocity, alpha-neutral position write from
      // outside the sim, and it is IDEMPOTENT — which is what lets the plan stay in the ref after
      // it has been applied. StrictMode builds this kernel twice from the same plan and the second
      // build produces exactly the same layout as the first.
      for (const [id, position] of plan.positions) {
        const index = k.indexOf(id)
        if (index < 0) continue
        k.pin(index, position.x, position.y, false)
        k.unpin(index, false)
      }
    }
    if (pending instanceof Promise) pending.then(publish)
    else publish()

    return () => {
      superseded = true                             // a late publish() now no-ops
      if (kernelRef.current === k) {
        kernelRef.current = null
        idsRef.current = []
      }
      k.dispose()
      busyRef.current = false
    }
  }, [graphInput, seed, seedPlanRef])

  // Live param tuning. Field-wise comparison so a fresh `params` literal each render does not
  // reheat the sim; only a value that really moved calls setParams (which re-warms alpha to 1).
  useEffect(() => {
    if (!params) return
    const live = paramsRef.current
    const changed: Partial<ForceParams> = {}
    let any = false
    for (const key of TUNABLE_KEYS) {
      const next = params[key]
      if (next === undefined || next === live[key]) continue
      // Union-keyed write: TS collapses `Partial<ForceParams>[TunableKey]` to `never` on the
      // write side. `next` is read straight out of params[key], so it is ForceParams[key] by
      // construction — the cast is a limitation of the indexed write, not a real widening.
      ;(changed as Record<string, unknown>)[key] = next
      any = true
    }
    if (any) handle.setParams(changed)
  })

  return handle
}
