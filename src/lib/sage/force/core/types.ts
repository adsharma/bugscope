// Vendored from unstoppable@ec3ef40 — packages/force/src/core/types.ts — verbatim
// The core contract. Every backend (naive-TS reference, three/GPU, Rust/Wasm)
// implements ForceKernel against these shapes; the reference below is the oracle
// they're diffed against. Zero deps by design — this subtree lifts as-is into a
// standalone packages/force/.

export interface GraphInput {
  nodes: ReadonlyArray<{ id: string; [meta: string]: unknown }>;
  // edges carry optional meta (a `type`, adapter properties) exactly like nodes — the kernel
  // reads only source/target/weight, but adapters + the gravity compiler ride the meta bag.
  edges: ReadonlyArray<{ source: string; target: string; weight?: number; [meta: string]: unknown }>;
}

export interface ForceParams {
  charge: number;          // n-body strength, negative = repel (d3 default -30)
  linkDistance: number;    // rest length (d3 default 30)
  linkStrength: number;    // 0..1 (d3 default ~1)
  center: [number, number];
  centerStrength: number;  // 0..1
  collideRadius?: number;  // 0/undefined disables collision
  velocityDecay: number;   // per-step damping — d3: v *= (1 - velocityDecay)
  dt: number;              // FIXED timestep — the determinism anchor (default 1)
  theta?: number;          // Barnes-Hut opening angle (default 0.9) — carried for later backends
  fixedPoint?: boolean;    // carried for the later Wasm consensus backend; core stays f32
  // Per-node repulsion MULTIPLIER in kernel dense index order (Stage-2 gravity). Scales how
  // hard EACH node repels others — folded into the SOURCE node's weight (asymmetric, d3-style:
  // node i's charge from j ∝ charge·chargeMul[j]·mass_i·mass_j/r²; i's own multiplier doesn't
  // enter its force from j). So a high-multiplier node carves out space without the product
  // blow-up of a symmetric mul_i·mul_j. Absent ⇒ every node uses the global scalar `charge`
  // (equivalently chargeMul≡1); because 1·mass is bit-exact in f32 AND Q16, the weighted-mass
  // path reduces byte-identically to the plain-mass path — zero-regression across every backend.
  chargeMul?: Float32Array;
  // Per-node collision-radius MULTIPLIER in dense index order (Stage-3 gravity: "available space
  // → force"). Each node claims a disk of radius `collideRadius·collideMul[i]`; a pair separates
  // when their disks overlap (pair distance = rad·mul[i] + rad·mul[j]). So a node that needs more
  // room (a big package) carves out a larger exclusion zone. Absent ⇒ the uniform `collideRadius·2`
  // distance (equivalently collideMul≡1) — byte-identical reduction. CPU-only (collision isn't
  // ported to the wasm/webgpu backends), which is exactly where /gravity runs (ts-bh).
  collideMul?: Float32Array;
  // Derived per-node world SIZE (dense order): S_leaf=1, S_parent=sqrt(Σ child S²)·pad — the
  // packed size of a node's subtree, bottom-up over the containment tree. When present it IS the
  // `collideMul` basis (compile sets collideMul = nodeS; a leaf's nodeS=1 preserves the default
  // radius). Absent for every existing path (the literal-spaceBasis route) ⇒ byte-identical.
  nodeS?: Float32Array;
  // Per-node OPENNESS threshold in dense index order (Phase-1 disclosure). Node i is "open" —
  // and discloses its children — once its on-screen footprint (collideRadius·collideMul[i]·k px)
  // reaches openAt[i]. ForceCanvas computes open[i] = footprint·k ≥ openAt[i] in one O(n) pass
  // per frame (a pure fn of k + collideMul, both known up-front ⇒ lag-free), and the flex card
  // gate admits a child only if its parent is open. 0 ⇒ always open (that node never gates its
  // children). Absent ⇒ no openness signal at all (every node ungated) — byte-identical to today.
  // Pure render/selection datum (CPU) — no sim backend reads it (/gravity runs ts-bh).
  openAt?: Float32Array;
  // CPU radial-halo pull strength (Phase-2 disclosure). The gravity compiler folds this into
  // params.radial.strength (the value applyRadial actually reads); carried here only so it can live
  // in `defaults` and be config/lever-tuned like any other scalar. Absent ⇒ the compiler's default
  // (0.1). Kernels read radial.strength, NOT this field — it's the raw knob, inert to the sim.
  radialStrength?: number;
  // d3-force alpha energy budget (all OPTIONAL, read as `?? default`). Forces are
  // scaled by the live `alpha`, which decays 1→0 each step and parks the sim at rest
  // once it drops below `alphaMin`. Any reheat/param-change/drag re-warms alpha to 1.
  alpha?: number;          // live per-step energy (default 1 — the value at init/reheat)
  alphaDecay?: number;     // per-step cooling: alpha += (alphaTarget-alpha)*alphaDecay (default 0.0228 ≈ 1−0.001^(1/300))
  alphaMin?: number;       // park threshold — stop stepping once alpha < alphaMin (default 0.001)
  alphaTarget?: number;    // the value alpha decays toward (default 0)
  // INERT SEAM (not yet wired into any integrate step). The future per-node gravity
  // well the graph→timeline morph will drive: a target position + pull strength per
  // node index (forceX/forceY toward `positions[i]`, scaled by `strength` and the live
  // alpha). The morph reheats alpha and lets the sim FLOW into the arrangement rather
  // than snapping. Typed here so the seam is named + typechecks; backends ignore it
  // until the morph is built. (Full design spec lives in docs/decisions.md.)
  forceTarget?: {
    positions: Float32Array; // interleaved [x0,y0,x1,y1,...] target per node index
    strength: number;        // 0..1 pull toward the target (0/undefined ⇒ inert)
    // per-node pull strength OVERRIDE in dense index order (Stage-2 gravity): applyTarget reads
    // `strengths?.[i] ?? strength`, so a rule can pull type X to its target while leaving Z loose.
    // Absent ⇒ every node uses the global `strength` (the Stage-1 whole-graph well).
    strengths?: Float32Array;
  };
  // Per-node RADIAL HALO arrangement (Phase-2 disclosure). Each node i with a radial parent orbits
  // it on a ring: applyRadial pulls i toward parentPos + radius·(cosθ_i, sinθ_i), where radius =
  // footprint[parent]·ring and footprint = collideRadius·collideMul[parent] (the parent's Stage-3
  // collision disk). The parent position x[pi]/y[pi] is read LIVE each step, so the halo tracks the
  // MOVING parent — a genuine force, not a static forceTarget. One-directional (only i moves toward
  // its slot; the parent is NOT pushed back) like applyTarget/applyCenter, and NOT alpha-scaled here
  // (integrate() scales the summed force by the live alpha, matching applyTarget). `parentIndex[i]` is
  // the dense index of i's radial parent, or <0 (or === i) when i has no radial parent (top-level/root,
  // or a parent whose level isn't arrange:"radial") ⇒ no halo. CPU-ONLY (ts-naive oracle + ts-bh
  // runtime) — NOT ported to wasm/webgpu/fixed, the SAME documented boundary as collision (/gravity
  // runs ts-bh). Absent or strength<=0 ⇒ inert ⇒ byte-identical reduction (proven for every backend).
  radial?: {
    parentIndex: Int32Array; // dense order: i's radial-parent dense index, or <0/self ⇒ no halo
    angle: Float32Array;     // dense order: θ_i = childOrdinal_i/childCount(parent)·2π (even spacing)
    strength: number;        // pull toward the ring slot (0/undefined ⇒ inert)
    ring: number;            // ring radius = footprint[parent]·ring
  };
}

export interface LayoutBuffers {
  count: number;
  x: Float32Array; y: Float32Array;
  vx: Float32Array; vy: Float32Array;
  mass: Float32Array;      // 1 + degree (d3 convention)
  fixed: Uint8Array;       // pin flags (0/1)
  csrOffsets: Uint32Array; // length count+1
  csrTargets: Uint32Array; // length 2*E (undirected → both directions)
  csrWeights: Float32Array;// length 2*E, parallel to csrTargets
}

export interface ForceKernel {
  init(graph: GraphInput, params: ForceParams, seed: number): void | Promise<void>;
  step(n?: number): void | Promise<void>;   // advance n fixed-dt steps (default 1)
  // Live parameter tuning — OPTIONAL. Backends that read params each step (CPU/webgl)
  // or hold mutable uniforms (webgpu) update in place without re-init; a backend that
  // can't cheaply live-update (wasm — params are baked in the worker/Rust Sim) simply
  // omits this and the caller (useForce) falls back to reheat().
  setParams?(partial: Partial<ForceParams>): void;
  positions(): Float32Array;                 // interleaved [x0,y0,x1,y1,...], length 2*count
  // `reheat` (OPTIONAL, default true = the historical unconditional reheat) lets a caller move an
  // already-pinned node without re-warming alpha to 1. A drag pins the same node every mousemove;
  // reheating each time holds the sim at maximum energy for the whole gesture, which is not what
  // d3-force does (one reheat at drag start, then alphaTarget≈0.3). Both are OPTIONAL on the
  // contract, so a backend that only implements the original 3-arg pin / 1-arg unpin (webgl,
  // webgpu, the Q16 twin) still satisfies this interface unchanged.
  pin(index: number, x: number, y: number, reheat?: boolean): void;
  unpin(index: number, reheat?: boolean): void;
  // OPTIONAL, and the non-reheating half of the same story: set the value alpha decays TOWARD
  // (d3's simulation.alphaTarget). setParams can also carry alphaTarget, but it reheats, so it
  // cannot express "release the drag and let alpha keep cooling from where it is".
  setAlphaTarget?(target: number): void;
  // OPTIONAL bulk WARM SEED. Writes x/y for every body from an interleaved dense-order buffer
  // ([x0,y0,x1,y1,...], the same shape positions() returns), zeroes ALL velocities, and — only
  // when `opts.alpha` is given — sets the live alpha to that absolute value. It NEVER reheats.
  // On a kernel with no pins this is bit-identical to the per-node
  // `pin(i, x, y, false); unpin(i, false)` loop a caller would otherwise write, which is the
  // seam it replaces: that pair is a complete, exact, zero-velocity, alpha-neutral position
  // write from outside the sim, and it is idempotent. `fixed` flags are deliberately left alone
  // (a pin is policy, not layout), so seeding a kernel mid-drag doesn't silently release the
  // dragged node. The contract this exists for: seed a SETTLED layout back into a same-graph
  // kernel and the first step() moves nothing — no jump to hide, no cross-fade to fake.
  seedPositions?(positions: Float32Array, opts?: { alpha?: number }): void;
  dispose(): void;
  readonly count: number;
  readonly indexOf: (id: string) => number;  // the adapter seam
  // d3-force alpha state so the driver can park the RAF at rest. `alpha` is the live
  // energy budget (1 hot → 0 cold); `isSettled` flips true once it drops below
  // alphaMin, signalling useForce to stop stepping until a reheat/param/drag re-warms.
  readonly alpha: number;
  readonly isSettled: boolean;
}

// Shared d3-force alpha defaults — the single source of truth every backend reads via
// `?? DEFAULT`. Kept here (zero-dep core) so CPU/GPU/wasm all cool identically.
export const ALPHA_DECAY_DEFAULT = 0.0228; // ≈ 1 − 0.001^(1/300): ~300 steps to alphaMin
export const ALPHA_MIN_DEFAULT = 0.001;
export const ALPHA_TARGET_DEFAULT = 0;
export const ALPHA_DEFAULT = 1;
