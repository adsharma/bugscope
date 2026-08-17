// WHICH FORCE KERNEL RUNS THIS GRAPH.
//
// Two backends live under src/lib/sage/force/backends now:
//
//   'ts-bh'  BarnesHutKernel — vendored TypeScript, runs ON THE MAIN THREAD, inside the one rAF
//            frame GraphView owns. Synchronous: tick() steps and the new positions are readable
//            in the same statement. No startup cost at all.
//   'wasm'   WasmKernel — the Rust solver, compiled to wasm, running in a MODULE WORKER. Its
//            step() is a postMessage round-trip, so positions carry one frame of latency and the
//            kernel takes tens of milliseconds to exist at all (worker spawn + wasm compile).
//
// Neither dominates. Below a few hundred bodies the main-thread kernel costs a fraction of a
// millisecond a frame and the worker's round-trip is pure overhead (plus a visible blank while it
// boots). Above a few thousand, the main-thread kernel is the frame: it eats the budget the
// renderer, the label pass and React all have to share, and moving it off-thread is the only way
// the picture stays interactive while it settles.
//
// So the choice is a size threshold, and this module is where it lives — a pure function, so the
// policy is testable without a Worker, a wasm runtime, or a browser.

/** The backend identifiers. Not an enum: these are logged, overridden and asserted as strings. */
export type KernelBackend = 'wasm' | 'ts-bh'

/** The QA lever's alphabet. 'auto' is the shipping policy — the threshold below. */
export type KernelBackendOverride = 'auto' | KernelBackend

/**
 * The crossover. Graphs with at least this many bodies go to the worker.
 *
 * A TUNABLE GUESS, NOT A MEASUREMENT — say so out loud, because the number looks authoritative and
 * is not. The reasoning: BarnesHut is O(n log n) per step with a quadtree rebuild every step, and
 * around 1.5k bodies a step starts landing in the 1-2ms range on this machine — the point where it
 * stops being noise inside a 16ms frame that also has to rebuild attributes, run the band frame,
 * project labels and paint. Below it, the worker's fixed costs (spawn + compile + a round-trip per
 * step) are strictly worse than the work they displace.
 *
 * Profile before defending it. The fixture ladder (src/fixtures/syntheticGraphs.ts) exists exactly
 * so this can be measured at 500 / 5,000 / 50,000 rather than argued about.
 */
export const WASM_NODE_THRESHOLD = 1500

/**
 * The QA override lever, read off `globalThis.KERNEL_BACKEND_OVERRIDE` (settable from the devtools
 * console before a database switch) or `import.meta.env.VITE_KERNEL_BACKEND_OVERRIDE`.
 *
 * The name is exported so both the reader and the checklist that tells a human what to type refer
 * to the same string.
 */
export const KERNEL_BACKEND_OVERRIDE_KEY = 'KERNEL_BACKEND_OVERRIDE'

export interface ChooseKernelBackendInput {
  /** Bodies in the graph about to be built — `graphInput.nodes.length`, not the picture's node count. */
  nodeCount: number
  /** Can this environment spawn a module Worker? False under vitest's node environment. */
  hasWorker: boolean
  /** Is there a WebAssembly runtime? */
  hasWasm: boolean
  /** QA lever; defaults to 'auto' (the threshold policy). */
  override?: KernelBackendOverride
}

/**
 * The policy.
 *
 * AVAILABILITY IS NOT NEGOTIABLE and it is checked first: 'wasm' needs both a Worker and a
 * WebAssembly runtime, and an override asking for a backend the environment cannot provide falls
 * back to 'ts-bh' rather than throwing. That fallback is what keeps the override safe to leave set
 * — a console flag typed in a browser cannot break a node test run or a stripped-down webview.
 *
 * 'ts-bh' always works, so an override to it is always honoured.
 */
export function chooseKernelBackend({
  nodeCount,
  hasWorker,
  hasWasm,
  override = 'auto',
}: ChooseKernelBackendInput): KernelBackend {
  const wasmAvailable = hasWorker && hasWasm
  if (!wasmAvailable) return 'ts-bh'
  if (override === 'wasm') return 'wasm'
  if (override === 'ts-bh') return 'ts-bh'
  return nodeCount >= WASM_NODE_THRESHOLD ? 'wasm' : 'ts-bh'
}

/**
 * Coerce whatever a human typed into the console (or wrote in a .env) to a legal override.
 * Anything unrecognised — undefined, a typo, a number — reads as 'auto': an override is a QA
 * convenience and must never be able to wedge the app into a backend nobody asked for.
 */
export function normalizeKernelBackendOverride(value: unknown): KernelBackendOverride {
  return value === 'wasm' || value === 'ts-bh' || value === 'auto' ? value : 'auto'
}

/**
 * What this environment can actually run. Split out from `chooseKernelBackend` so the policy stays
 * pure: this is the only part that touches globals, and it is never called from a test.
 *
 * `typeof` guards rather than `in` checks — under vitest's node environment `Worker` is genuinely
 * undefined (Node has `node:worker_threads`, which is not this API), so every test run resolves to
 * 'ts-bh' by construction and no suite ever spawns a browser worker.
 */
export function detectKernelSupport(): { hasWorker: boolean; hasWasm: boolean } {
  return {
    hasWorker: typeof Worker !== 'undefined',
    hasWasm: typeof WebAssembly !== 'undefined',
  }
}
