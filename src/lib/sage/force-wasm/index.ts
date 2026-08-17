// Vendored from unstoppable@ec3ef40 — packages/force-wasm/index.ts — verbatim.
//
// The .wasm ARTIFACT itself is vendored alongside as ./force.wasm (52,238 bytes, byte-identical
// to unstoppable's packages/force-wasm/force.wasm at ec3ef40). It is a BUILD OUTPUT of that
// repo's crates/force (build.sh); bugscope does not build it and must re-copy it whenever the
// crate changes upstream.
//
// The `new URL("./force.wasm", import.meta.url)` below is load-bearing in THREE environments and
// needs no adaptation in any of them:
//   * vitest/node  — the URL is file:, so the node:fs branch reads the file off disk;
//   * vite dev     — the URL is http://…/src/lib/sage/force-wasm/force.wasm, served as a static
//                    asset by the dev server, and fetched;
//   * vite build   — Vite statically recognises the `new URL(<literal>, import.meta.url)` asset
//                    pattern, emits force.wasm into dist/assets/ with a content hash, and rewrites
//                    this expression to the hashed URL. It also works from inside the module
//                    worker chunk, which is where it actually runs in the app.
// @sage/force-wasm — loads the vendored Rust→Wasm force backend. Hand-rolled numeric
// ABI (pointers + lengths), instantiated via plain WebAssembly.instantiate — NO
// wasm-bindgen. Regenerate force.wasm via crates/force/build.sh when the crate changes.

// The exported numeric ABI. Pointers are wasm linear-memory offsets (numbers). JS
// stages input arrays with alloc → writes a typed-array view → passes the pointer.
export interface ForceWasmExports {
  memory: WebAssembly.Memory;
  /** Reserve `len` bytes of wasm memory (8-byte aligned); returns the offset. */
  alloc(len: number): number;
  /** Release a prior alloc (same `len`). */
  dealloc(ptr: number, len: number): void;
  /** Copy staged SoA + CSR + params into the global Sim. count/edgeSlots are lengths. */
  fg_init(
    count: number,
    edgeSlots: number,
    x: number,
    y: number,
    mass: number,
    fixed: number,
    offsets: number,
    targets: number,
    weights: number,
    charge: number,
    linkDistance: number,
    linkStrength: number,
    centerX: number,
    centerY: number,
    centerStrength: number,
    velocityDecay: number,
    dt: number,
    theta: number,
    alpha: number,
    alphaDecay: number,
    alphaMin: number,
    alphaTarget: number,
    /** Offset of a 2*count f32 target-position buffer (graph→timeline morph well). */
    targetPositions: number,
    /** Per-node well pull (0 ⇒ inert). */
    targetStrength: number,
    /** Offset of a count-length f32 per-node repulsion multiplier (1.0 ⇒ uniform charge). */
    chargeMul: number,
  ): void;
  /** Advance n velocity-Verlet steps. */
  fg_step(n: number): void;
  /** Offset of the interleaved [x0,y0,...] buffer (len 2*count), refreshed per call. */
  fg_positions_ptr(): number;
  /** Pin body i at (x,y) with zero velocity. `reheat` nonzero ⇒ alpha←1 (the historical
   *  unconditional reheat); 0 ⇒ a pure position write, for a drag that re-pins the SAME
   *  node every frame and must not hold the sim at maximum energy for the whole gesture. */
  fg_pin(i: number, x: number, y: number, reheat: number): void;
  /** Release body i. `reheat` nonzero ⇒ alpha←1; 0 ⇒ release without re-warming. */
  fg_unpin(i: number, reheat: number): void;
  /** Set the value alpha decays toward (d3's alphaTarget) — live, and WITHOUT a reheat. */
  fg_set_alpha_target(target: number): void;
  /** Bulk warm seed: copy `len` f32s of interleaved [x0,y0,...] from `ptr` into the SoA,
   *  zero every velocity, and — when `setAlpha` is nonzero — write `alpha` absolutely.
   *  Never reheats; leaves `fixed` flags alone. The wasm half of ForceKernel.seedPositions. */
  fg_seed_positions(ptr: number, len: number, setAlpha: number, alpha: number): void;

  // ── fixed-point (Q_.16) consensus twin — same binary, pure-integer solver ──────
  // fgx_init takes the SAME f32 ABI as fg_init; the f32→Q16 conversion happens
  // inside wasm, identically to the TS FixedKernel.
  fgx_init(
    count: number,
    edgeSlots: number,
    x: number,
    y: number,
    mass: number,
    fixed: number,
    offsets: number,
    targets: number,
    weights: number,
    charge: number,
    linkDistance: number,
    linkStrength: number,
    centerX: number,
    centerY: number,
    centerStrength: number,
    velocityDecay: number,
    dt: number,
    theta: number,
    alpha: number,
    alphaDecay: number,
    alphaMin: number,
    alphaTarget: number,
    /** Offset of a 2*count f32 target-position buffer (graph→timeline morph well). */
    targetPositions: number,
    /** Per-node well pull in f32; wasm converts to Q16 via from_f32 (0 ⇒ inert). */
    targetStrength: number,
    /** Offset of a count-length f32 per-node repulsion multiplier; wasm converts to Q16 (1.0 ⇒ uniform). */
    chargeMul: number,
  ): void;
  /** Advance n fixed-point velocity-Verlet steps. */
  fgx_step(n: number): void;
  /** Offset of the interleaved [x0,y0,...] f32 buffer (deterministic Q16→f32). */
  fgx_positions_ptr(): number;
  /** Offset of the interleaved [x0,y0,...] raw i64 (Q16) buffer — the integer truth. */
  fgx_positions_fixed_ptr(): number;
  // The f32 path's drag/warm-start seams (a `reheat` flag, set_alpha_target, seed_positions)
  // are SCALAR-ONLY for now, so these keep their original unconditional-reheat shape — they
  // write straight into the state the consensus invariant is derived from, and mirroring them
  // needs a determinism review first (see the note in crates/force/src/lib.rs).
  fgx_pin(i: number, x: number, y: number): void;
  fgx_unpin(i: number): void;
}

// Cross-env loader: works in a Vite module worker (http import.meta.url → fetch) AND
// in a Node/vitest run (file:// → fs read). The `@vite-ignore` keeps Vite from trying
// to bundle node:fs into the browser worker (the branch is never reached there).
export async function initForceWasm(): Promise<ForceWasmExports> {
  const url = new URL("./force.wasm", import.meta.url);
  let source: BufferSource;
  if (url.protocol === "file:") {
    const { readFile } = await import(/* @vite-ignore */ "node:fs/promises");
    source = await readFile(url); // Buffer is a Uint8Array → valid BufferSource
  } else {
    source = await (await fetch(url)).arrayBuffer();
  }
  // Cast the overload result: `source` is a BufferSource, so this resolves to the
  // {module, instance} form (not the Module overload that returns a bare Instance).
  const { instance } = (await WebAssembly.instantiate(source, {})) as unknown as WebAssembly.WebAssemblyInstantiatedSource;
  return instance.exports as unknown as ForceWasmExports;
}
