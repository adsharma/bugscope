// Vendored from unstoppable@ec3ef40 — packages/force/src/backends/wasm/parity.test.ts — deviations:
// (1) the `@sage/force-wasm` import specifier is rewritten to the relative `../../../force-wasm`
//     (see driver.ts);
// (2) the HAVE_WASM gate resolved the artifact through `import.meta.resolve("@sage/force-wasm/
//     force.wasm")` — a workspace-package export that does not exist here. It resolves the
//     vendored copy relative to this file instead: `new URL("../../../force-wasm/force.wasm",
//     import.meta.url)`. Same gate, same semantics (skip the suite when the artifact is missing),
//     and the one-line comment above it is reworded to match ("vendored next to its loader").
// Everything else — every assertion, tolerance and comment — is upstream's, byte for byte.
//
// bugscope's own fixture case lives in src/lib/wasmKernelParity.test.ts — deliberately OUTSIDE
// this vendored tree, so this file stays a verbatim-modulo-imports copy re-vendorable by overwrite.
import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initForceWasm, type ForceWasmExports } from "../../../force-wasm";
import { stageAndInit, stageAndSeed, readPositions } from "./driver";
import { allocLayout } from "../../core/layout";
import { initPositions } from "../../core/init";
import { NaiveKernel } from "../ts/naive";
import { makePCG } from "../../core/prng";
import type { ForceParams, GraphInput } from "../../core/types";

// Headless proof that the Rust→Wasm backend tracks the TS oracle — no browser, no
// worker: we load the built force.wasm directly via the Node WebAssembly global and
// drive the SAME staging path the worker uses (stageAndInit/readPositions).
//
// NOT bit-exact: the wasm solver is pure f32, while the TS oracle keeps intermediates
// in f64 (and its quadtree carries COM in f64), rounding to f32 only on store. So they
// agree closely but not ULP-for-ULP — expected this phase. Bit-exact cross-device
// consensus is Phase 6's fixed-point feature.

// The wasm is vendored next to its loader; gate on its resolved path.
const HAVE_WASM = (() => {
  try {
    return existsSync(fileURLToPath(new URL("../../../force-wasm/force.wasm", import.meta.url)));
  } catch {
    return false;
  }
})();

const PARAMS: ForceParams = {
  charge: -30, linkDistance: 30, linkStrength: 1,
  center: [0, 0], centerStrength: 0.05, velocityDecay: 0.4, dt: 1, theta: 0.9,
};

function randomGraph(n: number, seed: number): GraphInput {
  const rng = makePCG(seed);
  const nodes = Array.from({ length: n }, (_, i) => ({ id: `n${i}` }));
  const edges: { source: string; target: string }[] = [];
  for (let i = 1; i < n; i++) edges.push({ source: `n${i}`, target: `n${Math.floor(rng.float01() * i)}` });
  for (let k = 0; k < n * 1.5; k++) {
    const a = Math.floor(rng.float01() * n), b = Math.floor(rng.float01() * n);
    if (a !== b) edges.push({ source: `n${a}`, target: `n${b}` });
  }
  return { nodes, edges };
}

// Drive the wasm backend end-to-end (same as the worker) → interleaved positions.
async function runWasm(g: GraphInput, params: ForceParams, seed: number, steps: number): Promise<Float32Array> {
  const w = await initForceWasm();
  const L = allocLayout(g);
  initPositions(L.count, seed, L.x, L.y); // identical seeded start to the CPU backends
  stageAndInit(
    w, L.count, L.csrTargets.length,
    { x: L.x, y: L.y, mass: L.mass, fixed: L.fixed, offsets: L.csrOffsets, targets: L.csrTargets, weights: L.csrWeights },
    params,
  );
  w.fg_step(steps);
  return readPositions(w, L.count);
}

// RMS radius about the centroid — the layout's overall size.
function scaleOf(p: Float32Array, n: number): number {
  let cx = 0, cy = 0;
  for (let i = 0; i < n; i++) { cx += p[2 * i]; cy += p[2 * i + 1]; }
  cx /= n; cy /= n;
  let ss = 0;
  for (let i = 0; i < n; i++) { const dx = p[2 * i] - cx, dy = p[2 * i + 1] - cy; ss += dx * dx + dy * dy; }
  return Math.sqrt(ss / n);
}

describe.skipIf(!HAVE_WASM)("WasmKernel parity (headless)", () => {
  it("is deterministic — same (graph,params,seed,steps) → identical positions across runs", async () => {
    const g = randomGraph(200, 7);
    const a = await runWasm(g, PARAMS, 42, 120);
    const b = await runWasm(g, PARAMS, 42, 120);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it("tracks the naive oracle within 3% (scaled RMS) after one integrated step", async () => {
    for (const n of [50, 200]) {
      for (const seed of [7, 13, 99]) {
        const g = randomGraph(n, seed);
        const ref = new NaiveKernel(); ref.init(g, PARAMS, seed); ref.step(1);
        const pa = ref.positions();
        const pb = await runWasm(g, PARAMS, seed, 1);
        const scale = scaleOf(pa, n);
        let sd = 0, md = 0;
        for (let i = 0; i < n; i++) {
          const d = Math.hypot(pa[2 * i] - pb[2 * i], pa[2 * i + 1] - pb[2 * i + 1]);
          sd += d * d; if (d > md) md = d;
        }
        expect(Math.sqrt(sd / n) / scale).toBeLessThan(0.03); // vs oracle (f64) — measured 0.74%
        expect(md / scale).toBeLessThan(0.05);                // measured 2.54% (single worst node)
      }
    }
  });

  it("settles to the same overall extent as the oracle within 5% (long horizon)", async () => {
    for (const n of [50, 200, 500]) {
      for (const seed of [7, 13, 99]) {
        const g = randomGraph(n, seed);
        const ref = new NaiveKernel(); ref.init(g, PARAMS, seed); ref.step(400);
        const pb = await runWasm(g, PARAMS, seed, 400);
        const ratio = scaleOf(pb, n) / scaleOf(ref.positions(), n);
        expect(ratio).toBeGreaterThan(0.95); // measured extent ratio ∈ [0.9966, 1.0021]
        expect(ratio).toBeLessThan(1.05);
      }
    }
  });

  it("tracks the naive oracle under a per-node chargeMul profile (within 3% scaled RMS)", async () => {
    // Stage-2 gravity through the f32 wasm Sim: the weighted-mass n-body must still track the
    // naive oracle (which runs the SAME source-scaled charge in core/forces.ts) after one step.
    for (const n of [50, 200]) {
      for (const seed of [7, 99]) {
        const g = randomGraph(n, seed);
        const chargeMul = new Float32Array(n);
        for (let i = 0; i < n; i++) chargeMul[i] = 1 + (i % 4); // mixed 1..4
        const params = { ...PARAMS, chargeMul };
        const ref = new NaiveKernel(); ref.init(g, params, seed); ref.step(1);
        const pa = ref.positions();
        const pb = await runWasm(g, params, seed, 1);
        const scale = scaleOf(pa, n);
        let sd = 0;
        for (let i = 0; i < n; i++) sd += (pa[2 * i] - pb[2 * i]) ** 2 + (pa[2 * i + 1] - pb[2 * i + 1]) ** 2;
        expect(Math.sqrt(sd / n) / scale).toBeLessThan(0.03);
      }
    }
  });

  it("honors pin: a pinned node holds fixed across steps", async () => {
    const g = randomGraph(60, 1);
    const w = await initForceWasm();
    const L = allocLayout(g);
    initPositions(L.count, 1, L.x, L.y);
    stageAndInit(
      w, L.count, L.csrTargets.length,
      { x: L.x, y: L.y, mass: L.mass, fixed: L.fixed, offsets: L.csrOffsets, targets: L.csrTargets, weights: L.csrWeights },
      PARAMS,
    );
    const i = L.index.indexOf("n5");
    w.fg_pin(i, 100, -50, 1);
    w.fg_step(50);
    let p = readPositions(w, L.count);
    expect(p[2 * i]).toBe(100); expect(p[2 * i + 1]).toBe(-50);
    w.fg_unpin(i, 1);
    w.fg_step(50);
    p = readPositions(w, L.count);
    expect(p[2 * i] === 100 && p[2 * i + 1] === -50).toBe(false);
  });
});

// ── the drag + warm-start seams across the ABI ────────────────────────────────
// Same three additions as the TS kernels (pin/unpin's `reheat` flag, a non-reheating
// alpha target, a bulk warm seed), spelled in the numeric ABI: flags are u32, the seed
// is a staged f32 buffer. There is no fg_alpha export to read, so every alpha claim here
// is proved the way the sim itself expresses alpha — a PARKED sim (alpha < alpha_min)
// stops moving on fg_step, and a reheated one starts again. That is the only property
// the driver actually depends on, so it is the right thing to assert.

// Boot a fresh wasm instance (its own SIM global) over `g`, seeded the CPU way.
async function bootWasm(g: GraphInput, params: ForceParams, seed: number) {
  const w = await initForceWasm();
  const L = allocLayout(g);
  initPositions(L.count, seed, L.x, L.y);
  stageAndInit(
    w, L.count, L.csrTargets.length,
    { x: L.x, y: L.y, mass: L.mass, fixed: L.fixed, offsets: L.csrOffsets, targets: L.csrTargets, weights: L.csrWeights },
    params,
  );
  return { w, L };
}

// Does another batch of steps move anything? The park signal, observed from outside.
function movesUnder(w: ForceWasmExports, count: number, steps: number): boolean {
  const before = readPositions(w, count);
  w.fg_step(steps);
  const after = readPositions(w, count);
  for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) return true;
  return false;
}

describe.skipIf(!HAVE_WASM)("wasm drag + warm-start seams (headless)", () => {
  const GRAPH = randomGraph(60, 1);

  it("fg_pin/fg_unpin with reheat=0 write position without waking a parked sim", async () => {
    const { w, L } = await bootWasm(GRAPH, PARAMS, 1);
    w.fg_step(2000);
    expect(movesUnder(w, L.count, 200)).toBe(false);   // parked

    const i = L.index.indexOf("n5");
    w.fg_pin(i, 100, -50, 0);
    let p = readPositions(w, L.count);
    expect(p[2 * i]).toBe(100); expect(p[2 * i + 1]).toBe(-50);   // exact position write
    expect(movesUnder(w, L.count, 200)).toBe(false);              // …and no energy spent
    w.fg_unpin(i, 0);
    expect(movesUnder(w, L.count, 200)).toBe(false);

    w.fg_pin(i, 120, -60, 1);                                     // the default path still reheats
    expect(movesUnder(w, L.count, 5)).toBe(true);
    p = readPositions(w, L.count);
    expect(p[2 * i]).toBe(120); expect(p[2 * i + 1]).toBe(-60);   // …and the pin still holds
  });

  it("fg_set_alpha_target holds the sim hot at the target, and releasing it lets it park", async () => {
    const { w, L } = await bootWasm(GRAPH, PARAMS, 1);
    w.fg_step(2000);
    expect(movesUnder(w, L.count, 200)).toBe(false);

    w.fg_set_alpha_target(0.3);
    expect(movesUnder(w, L.count, 200)).toBe(false);   // a target alone does NOT wake a parked sim

    w.fg_pin(0, 0, 0, 1); w.fg_unpin(0, 1);            // the drag's FIRST pin is what restarts it
    w.fg_step(2000);
    expect(movesUnder(w, L.count, 5)).toBe(true);      // held at 0.3 — a drag never settles

    w.fg_set_alpha_target(0);                          // release: cool from here, not from 1
    w.fg_step(2000);
    expect(movesUnder(w, L.count, 200)).toBe(false);
  });

  it("fg_seed_positions writes the layout exactly and never reheats", async () => {
    const settled = new NaiveKernel(); settled.init(GRAPH, PARAMS, 1); settled.step(600);
    const P = settled.positions();

    const { w, L } = await bootWasm(GRAPH, PARAMS, 1);
    w.fg_step(2000);                                    // park it first
    stageAndSeed(w, P);                                 // no alpha option ⇒ budget untouched
    expect(Array.from(readPositions(w, L.count))).toEqual(Array.from(P));   // f32→f32, exact
    expect(movesUnder(w, L.count, 200)).toBe(false);    // still parked — a seed costs nothing

    stageAndSeed(w, P, 0.4);                            // an absolute alpha, not a reheat
    expect(Array.from(readPositions(w, L.count))).toEqual(Array.from(P));
    expect(movesUnder(w, L.count, 5)).toBe(true);
  });

  it("fg_seed_positions is deterministic and matches the TS kernels through the same seam", async () => {
    const settled = new NaiveKernel(); settled.init(GRAPH, PARAMS, 1); settled.step(600);
    const P = settled.positions();
    const n = settled.count;

    const runSeeded = async () => {
      const { w, L } = await bootWasm(GRAPH, PARAMS, 1);
      w.fg_step(37);                                    // a history the seed must erase
      stageAndSeed(w, P, 0.4);
      w.fg_step(1);
      return readPositions(w, L.count);
    };
    const a = await runSeeded();
    const b = await runSeeded();
    expect(Array.from(a)).toEqual(Array.from(b));       // same seed, same graph → same layout

    const ref = new NaiveKernel(); ref.init(GRAPH, PARAMS, 1); ref.step(37);
    ref.seedPositions(P, { alpha: 0.4 });
    ref.step(1);
    const pa = ref.positions();
    const scale = scaleOf(pa, n);
    let sd = 0;
    for (let i = 0; i < n; i++) sd += (pa[2 * i] - a[2 * i]) ** 2 + (pa[2 * i + 1] - a[2 * i + 1]) ** 2;
    expect(Math.sqrt(sd / n) / scale).toBeLessThan(0.03);   // the usual f32-vs-f64 oracle band
  });

  it("a settled layout seeded back at its own energy gives a motionless first frame", async () => {
    const settled = new NaiveKernel(); settled.init(GRAPH, PARAMS, 1); settled.step(600);
    const P = settled.positions();
    expect(settled.isSettled).toBe(true);

    const { w, L } = await bootWasm(GRAPH, PARAMS, 1);   // a COLD sim — alpha 1, random start
    stageAndSeed(w, P, settled.alpha);                   // …handed the settled picture + its energy
    w.fg_step(1);
    expect(Array.from(readPositions(w, L.count))).toEqual(Array.from(P));   // not "close" — unmoved
  });
});
