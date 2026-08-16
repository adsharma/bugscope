// Vendored from unstoppable@996723a — packages/force/src/backends/ts/barnesHut.test.ts — verbatim
import { describe, it, expect } from "vitest";
import { BarnesHutKernel } from "./barnesHut";
import { NaiveKernel } from "./naive";
import { makePCG } from "../../core/prng";
import type { ForceParams, GraphInput } from "../../core/types";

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
