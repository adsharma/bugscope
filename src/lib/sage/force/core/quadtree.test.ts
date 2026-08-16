// Vendored from unstoppable@996723a — packages/force/src/core/quadtree.test.ts — verbatim
import { describe, it, expect } from "vitest";
import { allocLayout } from "./layout";
import { initPositions } from "./init";
import { applyCharge } from "./forces";
import { QuadTree, accumulateCharge } from "./quadtree";
import { makePCG } from "./prng";
import type { ForceParams, GraphInput } from "./types";

const PARAMS: ForceParams = {
  charge: -30, linkDistance: 30, linkStrength: 1,
  center: [0, 0], centerStrength: 0.05, velocityDecay: 0.6, dt: 1, theta: 0.9,
};

// connected random graph (spanning tree + extra edges) — degree spread gives the
// tree a real mass distribution to approximate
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

function laidOut(n: number, seed: number) {
  const L = allocLayout(randomGraph(n, seed));
  initPositions(L.count, seed, L.x, L.y);
  return L;
}

// global RMS relative force error between BH and the naive oracle, on IDENTICAL
// positions — the direct measure of "same charge sum". Per-node relative error is
// large only where the reference force ~cancels (tiny denominator); the aggregate
// is the honest BH quality number.
function forceRel(n: number, seed: number): number {
  const L = laidOut(n, seed);
  const rx = new Float32Array(n), ry = new Float32Array(n);
  const bx = new Float32Array(n), by = new Float32Array(n);
  applyCharge(L, PARAMS, rx, ry);
  accumulateCharge(L, PARAMS, bx, by);
  let ref2 = 0, err2 = 0;
  for (let i = 0; i < n; i++) {
    const ex = bx[i] - rx[i], ey = by[i] - ry[i];
    ref2 += rx[i] * rx[i] + ry[i] * ry[i];
    err2 += ex * ex + ey * ey;
  }
  return Math.sqrt(err2 / ref2);
}

describe("QuadTree / accumulateCharge (Barnes-Hut charge)", () => {
  // Justified tolerance: with theta=0.9 the aggregate force error is ~1-2% (see
  // measured numbers below); 5% is a safe ceiling with headroom for seed variance.
  it("approximates the naive applyCharge sum within 5% (global RMS) across sizes", () => {
    for (const n of [50, 200, 500]) {
      for (const seed of [1, 7, 42]) {
        const rel = forceRel(n, seed);
        expect(rel).toBeLessThan(0.05);   // measured: N=50 ~2.0%, N=200 ~1.3%, N=500 ~0.9%
      }
    }
  });

  it("is deterministic: identical positions → byte-identical force output", () => {
    const L = laidOut(200, 7);
    const ax = new Float32Array(200), ay = new Float32Array(200);
    const bx = new Float32Array(200), by = new Float32Array(200);
    accumulateCharge(L, PARAMS, ax, ay);
    accumulateCharge(L, PARAMS, bx, by);
    expect(Array.from(ax)).toEqual(Array.from(bx));
    expect(Array.from(ay)).toEqual(Array.from(by));
  });

  it("a persistent tree gives the same result as a fresh one (pool reuse is clean)", () => {
    const L = laidOut(120, 3);
    const t = new QuadTree();
    const ax = new Float32Array(120), ay = new Float32Array(120);
    t.build(L); t.accumulateCharge(L, PARAMS, ax, ay);
    // reuse the SAME tree on a bigger graph, then back to the original — pools grow
    const big = laidOut(400, 9);
    t.build(big); t.accumulateCharge(big, PARAMS, new Float32Array(400), new Float32Array(400));
    const bx = new Float32Array(120), by = new Float32Array(120);
    t.build(L); t.accumulateCharge(L, PARAMS, bx, by);
    expect(Array.from(ax)).toEqual(Array.from(bx));
    expect(Array.from(ay)).toEqual(Array.from(by));
  });

  it("handles empty and single-node graphs (no self-force, no throw)", () => {
    const empty = allocLayout({ nodes: [], edges: [] });
    expect(() => accumulateCharge(empty, PARAMS, new Float32Array(0), new Float32Array(0))).not.toThrow();

    const one = allocLayout({ nodes: [{ id: "a" }], edges: [] });
    initPositions(1, 1, one.x, one.y);
    const fx = new Float32Array(1), fy = new Float32Array(1);
    accumulateCharge(one, PARAMS, fx, fy);
    expect(fx[0]).toBe(0); expect(fy[0]).toBe(0);   // nothing to repel from
  });

  it("survives coincident points (EPS clamp, chained leaf — finite forces, no hang)", () => {
    const L = allocLayout({ nodes: [{ id: "a" }, { id: "b" }, { id: "c" }], edges: [] });
    L.x[0] = 5; L.y[0] = 5;
    L.x[1] = 5; L.y[1] = 5;     // exactly coincident with a
    L.x[2] = 5; L.y[2] = 5;     // three-way coincidence → depth floor + chain
    const fx = new Float32Array(3), fy = new Float32Array(3);
    accumulateCharge(L, PARAMS, fx, fy);
    for (let i = 0; i < 3; i++) { expect(Number.isFinite(fx[i])).toBe(true); expect(Number.isFinite(fy[i])).toBe(true); }
  });

  it("matches the oracle when mass is highly skewed (a hub touches everyone)", () => {
    const n = 200;
    const nodes = [{ id: "hub" }, ...Array.from({ length: n }, (_, i) => ({ id: `r${i}` }))];
    const edges = Array.from({ length: n }, (_, i) => ({ source: "hub", target: `r${i}` }));
    const L = allocLayout({ nodes, edges });
    initPositions(L.count, 4, L.x, L.y);
    const rx = new Float32Array(L.count), ry = new Float32Array(L.count);
    const bx = new Float32Array(L.count), by = new Float32Array(L.count);
    applyCharge(L, PARAMS, rx, ry);
    accumulateCharge(L, PARAMS, bx, by);
    let ref2 = 0, err2 = 0;
    for (let i = 0; i < L.count; i++) {
      ref2 += rx[i] * rx[i] + ry[i] * ry[i];
      err2 += (bx[i] - rx[i]) ** 2 + (by[i] - ry[i]) ** 2;
    }
    expect(Math.sqrt(err2 / ref2)).toBeLessThan(0.05);
  });
});
