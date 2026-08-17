// Vendored from unstoppable@ec3ef40 — packages/force/src/backends/ts/barnesHut.test.ts — verbatim
import { describe, it, expect } from "vitest";
import { BarnesHutKernel } from "./barnesHut";
import { NaiveKernel } from "./naive";
import { makePCG } from "../../core/prng";
import { ALPHA_MIN_DEFAULT, type ForceParams, type GraphInput } from "../../core/types";

const PARAMS: ForceParams = {
  charge: -30, linkDistance: 30, linkStrength: 1,
  center: [0, 0], centerStrength: 0.05, velocityDecay: 0.6, dt: 1, theta: 0.9,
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

// RMS radius about the centroid — the layout's overall size
function scaleOf(p: Float32Array, n: number): number {
  let cx = 0, cy = 0;
  for (let i = 0; i < n; i++) { cx += p[2 * i]; cy += p[2 * i + 1]; }
  cx /= n; cy /= n;
  let ss = 0;
  for (let i = 0; i < n; i++) { const dx = p[2 * i] - cx, dy = p[2 * i + 1] - cy; ss += dx * dx + dy * dy; }
  return Math.sqrt(ss / n);
}

function kinetic(k: BarnesHutKernel): number {
  const a = k.positions(); k.step(1); const b = k.positions();
  let e = 0; for (let i = 0; i < b.length; i++) { const d = b[i] - a[i]; e += d * d; }
  return e;
}

describe("BarnesHutKernel", () => {
  it("is bit-for-bit deterministic for the same (graph, params, seed, ticks)", () => {
    const g = randomGraph(200, 7);
    const a = new BarnesHutKernel(); a.init(g, PARAMS, 42); a.step(120);
    const b = new BarnesHutKernel(); b.init(g, PARAMS, 42); b.step(120);
    expect(Array.from(a.positions())).toEqual(Array.from(b.positions()));
  });

  it("step(n) equals n×step(1) (the same invariant the oracle holds)", () => {
    const g = randomGraph(120, 3);
    const a = new BarnesHutKernel(); a.init(g, PARAMS, 5);
    for (let i = 0; i < 100; i++) a.step(1);
    const b = new BarnesHutKernel(); b.init(g, PARAMS, 5); b.step(100);
    expect(Array.from(a.positions())).toEqual(Array.from(b.positions()));
  });

  // Per-position agreement is only meaningful at short horizon: the damped n-body
  // system is chaotic, so tiny per-step charge differences amplify into divergent
  // (but statistically identical) trajectories over a long run. At a single
  // integrated step the layouts still track tightly. (Aggregate size agreement at
  // the long horizon is the settled-extent test below.)
  it("tracks the naive oracle within 3% (scaled RMS) after one integrated step", () => {
    for (const n of [50, 200]) {
      for (const seed of [7, 13, 99]) {
        const g = randomGraph(n, seed);
        const a = new NaiveKernel(); a.init(g, PARAMS, seed); a.step(1);
        const b = new BarnesHutKernel(); b.init(g, PARAMS, seed); b.step(1);
        const pa = a.positions(), pb = b.positions();
        const scale = scaleOf(pa, n);
        let sd = 0, md = 0;
        for (let i = 0; i < n; i++) {
          const d = Math.hypot(pa[2 * i] - pb[2 * i], pa[2 * i + 1] - pb[2 * i + 1]);
          sd += d * d; if (d > md) md = d;
        }
        expect(Math.sqrt(sd / n) / scale).toBeLessThan(0.03);   // measured <1.1%
        expect(md / scale).toBeLessThan(0.05);                  // measured <2.8%
      }
    }
  });

  it("settles to the same overall extent as the oracle within 5% (long horizon)", () => {
    for (const n of [50, 200, 500]) {
      for (const seed of [7, 13, 99]) {
        const g = randomGraph(n, seed);
        const a = new NaiveKernel(); a.init(g, PARAMS, seed); a.step(400);
        const b = new BarnesHutKernel(); b.init(g, PARAMS, seed); b.step(400);
        const ratio = scaleOf(b.positions(), n) / scaleOf(a.positions(), n);
        expect(ratio).toBeGreaterThan(0.95);   // measured within 1%
        expect(ratio).toBeLessThan(1.05);
      }
    }
  });

  it("energy trends down (the system settles under damping)", () => {
    const k = new BarnesHutKernel();
    k.init(randomGraph(200, 3), PARAMS, 3);
    k.step(10);
    const early = kinetic(k);
    k.step(400);
    const late = kinetic(k);
    expect(late).toBeLessThan(early);
    expect(late).toBeLessThan(early * 0.1);   // meaningfully settled
  });

  it("pin holds a node fixed; unpin releases it", () => {
    const k = new BarnesHutKernel();
    k.init(randomGraph(60, 1), PARAMS, 1);
    const i = k.indexOf("n5");
    k.pin(i, 100, -50);
    k.step(50);
    let p = k.positions();
    expect(p[2 * i]).toBe(100); expect(p[2 * i + 1]).toBe(-50);
    k.unpin(i);
    k.step(50);
    p = k.positions();
    expect(p[2 * i] === 100 && p[2 * i + 1] === -50).toBe(false);
  });

  it("exposes the id→index seam and count", () => {
    const k = new BarnesHutKernel();
    k.init(randomGraph(30, 1), PARAMS, 1);
    expect(k.count).toBe(30);
    expect(k.indexOf("n0")).toBeGreaterThanOrEqual(0);
    expect(k.indexOf("nope")).toBe(-1);
  });
});

// The drag + warm-start seams. Three additions, one story: alpha is an ENERGY BUDGET, and
// the original API spent it on every position write. A drag calls pin() on each mousemove,
// so an unconditional reheat holds the sim at maximum energy for the whole gesture and the
// release slams it back to 1 — where d3-force does one reheat at drag start, alphaTarget≈0.3
// while dragging, and alphaTarget(0) on release with alpha cooling from wherever it is. And a
// warm start — dropping a layout you already have into a fresh kernel — is a position write
// that must cost NO energy at all, or the picture jumps before it settles.
//
// So: pin/unpin take a trailing `reheat` flag (default true = the historical behaviour, which
// is why every test above is untouched); setAlphaTarget moves the target without reheating;
// and seedPositions is the batched, whole-graph form of the pin/unpin(false) pair — the last
// of which is asserted here directly, because that equivalence is the seam's contract.
describe("BarnesHutKernel — drag + warm-start seams", () => {
  const GRAPH = randomGraph(60, 1);

  // A genuinely settled layout for this graph — the thing a warm start hands back.
  function settledKernel(): BarnesHutKernel {
    const k = new BarnesHutKernel();
    k.init(GRAPH, PARAMS, 1);
    k.step(600);
    return k;
  }

  // Positions are checked bit-for-bit; velocity has no getter, so it is proved the only way
  // it is observable — a kernel WITH step history and a kernel WITHOUT must step identically
  // once both have been written to. That can only hold if the write zeroed velocity.
  it("pin(…, false) writes position exactly, zeroes velocity, and spends no alpha", () => {
    const P = settledKernel().positions();
    const warmParams: ForceParams = { ...PARAMS, alpha: 0.2 };

    const withHistory = new BarnesHutKernel();
    withHistory.init(GRAPH, warmParams, 1);
    withHistory.step(20);                       // real velocities, alpha cooled off 0.2
    const alphaBefore = withHistory.alpha;
    const settledBefore = withHistory.isSettled;
    for (let i = 0; i < withHistory.count; i++) {
      withHistory.pin(i, P[2 * i], P[2 * i + 1], false);
      withHistory.unpin(i, false);
    }

    expect(Array.from(withHistory.positions())).toEqual(Array.from(P));   // exact
    expect(withHistory.alpha).toBe(alphaBefore);                          // no reheat
    expect(withHistory.isSettled).toBe(settledBefore);

    const noHistory = new BarnesHutKernel();
    noHistory.init(GRAPH, { ...PARAMS, alpha: alphaBefore }, 1);          // vx/vy start at 0
    for (let i = 0; i < noHistory.count; i++) {
      noHistory.pin(i, P[2 * i], P[2 * i + 1], false);
      noHistory.unpin(i, false);
    }
    withHistory.step(5);
    noHistory.step(5);
    expect(Array.from(withHistory.positions())).toEqual(Array.from(noHistory.positions()));
  });

  it("pin/unpin still reheat by default — the original behaviour is the default path", () => {
    const k = new BarnesHutKernel();
    k.init(GRAPH, PARAMS, 1);
    k.step(600);
    expect(k.isSettled).toBe(true);
    k.pin(0, 10, 10);
    expect(k.alpha).toBe(1);
    expect(k.isSettled).toBe(false);
    k.step(600);
    expect(k.isSettled).toBe(true);
    k.unpin(0);
    expect(k.alpha).toBe(1);
    expect(k.isSettled).toBe(false);
  });

  it("setAlphaTarget holds alpha at the target, without a reheat and without touching params", () => {
    const params: ForceParams = { ...PARAMS };
    const k = new BarnesHutKernel();
    k.init(GRAPH, params, 1);
    k.step(50);
    const before = k.alpha;

    k.setAlphaTarget(0.3);
    expect(k.alpha).toBe(before);                 // setting the target spends nothing
    expect(params.alphaTarget).toBeUndefined();   // the caller's long-lived object is not written

    k.step(400);
    expect(k.alpha).toBeGreaterThan(0.299);       // converged onto the target and parked there
    expect(k.alpha).toBeLessThan(0.301);
    expect(k.isSettled).toBe(false);              // 0.3 ≫ alphaMin — a drag never settles

    k.setAlphaTarget(0);                          // release: cool from HERE, not from 1
    expect(k.alpha).toBeGreaterThan(0.299);
    k.step(400);
    expect(k.isSettled).toBe(true);
  });

  it("setAlphaTarget does not wake a parked sim (neither does d3's)", () => {
    const k = settledKernel();
    expect(k.isSettled).toBe(true);
    k.setAlphaTarget(0.3);
    expect(k.isSettled).toBe(true);
    expect(k.alpha).toBeLessThan(ALPHA_MIN_DEFAULT);
  });

  it("seedPositions is bit-identical to the per-node pin/unpin(false) loop it replaces", () => {
    const P = settledKernel().positions();
    const warmParams: ForceParams = { ...PARAMS, alpha: 0.2 };

    const bulk = new BarnesHutKernel(); bulk.init(GRAPH, warmParams, 1); bulk.step(20);
    const loop = new BarnesHutKernel(); loop.init(GRAPH, warmParams, 1); loop.step(20);

    bulk.seedPositions(P);
    for (let i = 0; i < loop.count; i++) {
      loop.pin(i, P[2 * i], P[2 * i + 1], false);
      loop.unpin(i, false);
    }

    expect(Array.from(bulk.positions())).toEqual(Array.from(loop.positions()));
    expect(bulk.alpha).toBe(loop.alpha);
    expect(bulk.isSettled).toBe(loop.isSettled);
    bulk.step(30);
    loop.step(30);   // identical trajectories ⇒ the hidden state (velocity) matched too
    expect(Array.from(bulk.positions())).toEqual(Array.from(loop.positions()));
  });

  it("seedPositions is deterministic — two identical seeds run to identical layouts", () => {
    const P = settledKernel().positions();
    const a = new BarnesHutKernel(); a.init(GRAPH, PARAMS, 1); a.step(7);
    const b = new BarnesHutKernel(); b.init(GRAPH, PARAMS, 9); b.step(31);   // different histories
    a.seedPositions(P, { alpha: 0.3 });
    b.seedPositions(P, { alpha: 0.3 });
    expect(Array.from(a.positions())).toEqual(Array.from(b.positions()));
    a.step(120);
    b.step(120);
    expect(Array.from(a.positions())).toEqual(Array.from(b.positions()));
  });

  // The contract the whole seam exists for. A settled layout seeded back into a same-graph
  // kernel is already at rest: the kernel knows it (isSettled), and step() has nothing to do.
  it("seeding a settled layout into a same-graph kernel gives a motionless first frame", () => {
    const settled = settledKernel();
    const P = settled.positions();
    const k = new BarnesHutKernel();
    k.init(GRAPH, PARAMS, 1);                       // a COLD kernel — alpha 1, random start
    k.seedPositions(P, { alpha: settled.alpha });   // …handed the settled picture + its energy
    expect(k.isSettled).toBe(true);
    k.step(1);
    expect(Array.from(k.positions())).toEqual(Array.from(P));   // not "close" — unmoved
  });

  // The same seed with real warm-start energy still barely moves: the layout is at a minimum,
  // so the residual force is tiny even before alpha scales it down.
  it("a warm-alpha seed of a settled layout moves nothing visible on the first frame", () => {
    const P = settledKernel().positions();
    const k = new BarnesHutKernel();
    k.init(GRAPH, PARAMS, 1);
    k.seedPositions(P, { alpha: 0.1 });
    k.step(1);
    const q = k.positions();
    let worst = 0;
    for (let i = 0; i < k.count; i++) {
      const d = Math.hypot(q[2 * i] - P[2 * i], q[2 * i + 1] - P[2 * i + 1]);
      if (d > worst) worst = d;
    }
    expect(worst / scaleOf(P, k.count)).toBeLessThan(0.005);   // measured 0.28% of layout extent
  });

  it("seedPositions sets alpha absolutely, never to a reheat's 1", () => {
    const P = settledKernel().positions();

    const hot = new BarnesHutKernel(); hot.init(GRAPH, PARAMS, 1); hot.step(600);
    expect(hot.isSettled).toBe(true);
    hot.seedPositions(P, { alpha: 0.25 });
    expect(hot.alpha).toBe(0.25);        // the value asked for — not ALPHA_DEFAULT
    expect(hot.isSettled).toBe(false);   // re-derived from that alpha, not forced

    const cold = new BarnesHutKernel(); cold.init(GRAPH, PARAMS, 1); cold.step(10);
    const alphaBefore = cold.alpha;
    cold.seedPositions(P);               // no alpha option ⇒ the budget is not touched at all
    expect(cold.alpha).toBe(alphaBefore);
    expect(cold.isSettled).toBe(false);

    const dead = new BarnesHutKernel(); dead.init(GRAPH, PARAMS, 1);
    dead.seedPositions(P, { alpha: 0 }); // seeding at zero energy parks the sim on the spot
    expect(dead.alpha).toBe(0);
    expect(dead.isSettled).toBe(true);
  });

  it("tracks the naive oracle through the new seams (within 3% scaled RMS after one step)", () => {
    for (const seed of [7, 13]) {
      const g = randomGraph(120, seed);
      const settled = new NaiveKernel(); settled.init(g, PARAMS, seed); settled.step(400);
      const start = settled.positions();

      const a = new NaiveKernel(); a.init(g, PARAMS, seed);
      const b = new BarnesHutKernel(); b.init(g, PARAMS, seed);
      for (const k of [a, b]) {
        k.seedPositions(start, { alpha: 0.4 });
        k.setAlphaTarget(0.3);
        k.pin(0, 0, 0, false);
        k.unpin(0, false);
        k.step(1);
      }
      const pa = a.positions(), pb = b.positions();
      const scale = scaleOf(pa, 120);
      let sd = 0;
      for (let i = 0; i < 120; i++) sd += (pa[2 * i] - pb[2 * i]) ** 2 + (pa[2 * i + 1] - pb[2 * i + 1]) ** 2;
      expect(Math.sqrt(sd / 120) / scale).toBeLessThan(0.03);
      expect(a.alpha).toBeCloseTo(b.alpha, 10);   // the alpha budget is backend-independent
    }
  });
});
