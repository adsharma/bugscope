// Vendored from unstoppable@996723a — packages/force/src/core/forces.test.ts — verbatim
import { describe, it, expect } from "vitest";
import { ReferenceKernel } from "./forces";
import { buildIndex } from "./graph";
import type { ForceParams, GraphInput } from "./types";

const PARAMS: ForceParams = {
  charge: -30,
  linkDistance: 30,
  linkStrength: 1,
  center: [0, 0],
  centerStrength: 0.05,
  velocityDecay: 0.6,
  dt: 1,
};

// a 12-node ring + a hub connected to every ring node
function ringWithHub(): GraphInput {
  const n = 12;
  const nodes = [{ id: "hub" }, ...Array.from({ length: n }, (_, i) => ({ id: `r${i}` }))];
  const edges: Array<{ source: string; target: string; weight?: number }> = [];
  for (let i = 0; i < n; i++) {
    edges.push({ source: `r${i}`, target: `r${(i + 1) % n}` });
    edges.push({ source: "hub", target: `r${i}` });
  }
  return { nodes, edges };
}

// total kinetic energy Σ (vx²+vy²) — read straight off the SoA via a probe kernel
function kinetic(k: ReferenceKernel): number {
  // positions() is public; velocity isn't — re-derive KE from a one-step delta.
  const before = k.positions();
  k.step(1);
  const after = k.positions();
  let e = 0;
  for (let i = 0; i < after.length; i++) { const d = after[i] - before[i]; e += d * d; }
  return e;   // Σ displacement² ∝ speed² at fixed dt
}

describe("ReferenceKernel", () => {
  it("exposes the id→index seam and count", () => {
    const k = new ReferenceKernel();
    k.init(ringWithHub(), PARAMS, 1);
    expect(k.count).toBe(13);
    expect(k.indexOf("hub")).toBeGreaterThanOrEqual(0);
    expect(k.indexOf("nope")).toBe(-1);
  });

  it("is bit-for-bit reproducible for the same (graph, seed, tickCount)", () => {
    const a = new ReferenceKernel(); a.init(ringWithHub(), PARAMS, 42); a.step(150);
    const b = new ReferenceKernel(); b.init(ringWithHub(), PARAMS, 42); b.step(150);
    expect(Array.from(a.positions())).toEqual(Array.from(b.positions()));
  });

  it("reaches the same state stepping one-at-a-time vs in a batch", () => {
    const a = new ReferenceKernel(); a.init(ringWithHub(), PARAMS, 5);
    for (let i = 0; i < 100; i++) a.step(1);
    const b = new ReferenceKernel(); b.init(ringWithHub(), PARAMS, 5); b.step(100);
    expect(Array.from(a.positions())).toEqual(Array.from(b.positions()));
  });

  it("is invariant to node/edge input order", () => {
    const g = ringWithHub();
    const shuffled: GraphInput = {
      nodes: [...g.nodes].reverse(),
      edges: [...g.edges].reverse(),
    };
    const a = new ReferenceKernel(); a.init(g, PARAMS, 9); a.step(120);
    const b = new ReferenceKernel(); b.init(shuffled, PARAMS, 9); b.step(120);
    // compare by id (dense index is canonical, so identical) — positions match
    const pa = a.positions(), pb = b.positions();
    for (const node of g.nodes) {
      const i = a.indexOf(node.id), j = b.indexOf(node.id);
      expect(pb[2 * j]).toBeCloseTo(pa[2 * i], 5);
      expect(pb[2 * j + 1]).toBeCloseTo(pa[2 * i + 1], 5);
    }
  });

  it("energy trends down (the system settles under damping)", () => {
    const k = new ReferenceKernel();
    k.init(ringWithHub(), PARAMS, 3);
    k.step(10);                       // let the transient develop
    const early = kinetic(k);
    k.step(400);                      // then run it out
    const late = kinetic(k);
    expect(late).toBeLessThan(early);
    expect(late).toBeLessThan(early * 0.1);   // meaningfully settled, not marginal
  });

  it("positions() is interleaved [x0,y0,x1,y1,…] of length 2*count", () => {
    const k = new ReferenceKernel();
    k.init(ringWithHub(), PARAMS, 1);
    expect(k.positions().length).toBe(2 * k.count);
  });

  it("morph well (forceTarget) pulls a free node toward its target; a fixed node stays", () => {
    // isolate the well: no charge / links / center — only the target spring acts.
    const P: ForceParams = {
      charge: 0, linkDistance: 30, linkStrength: 0, center: [0, 0], centerStrength: 0,
      velocityDecay: 0.4, dt: 1,
    };
    const g: GraphInput = { nodes: [{ id: "a" }, { id: "b" }], edges: [] };
    const targets = new Float32Array([500, 0, -500, 0]);   // a→(500,0), b→(-500,0)
    const k = new ReferenceKernel();
    k.init(g, { ...P, forceTarget: { positions: targets, strength: 0.3 } }, 1);
    const a = k.indexOf("a"), b = k.indexOf("b");

    k.pin(b, 0, 0);                       // pin b at origin — the well must NOT move it
    const ax0 = k.positions()[2 * a];
    k.step(200);
    const end = k.positions();

    // a marched toward its target x=500 (closer than it started)
    expect(end[2 * a]).toBeGreaterThan(ax0);
    expect(Math.abs(end[2 * a] - 500)).toBeLessThan(Math.abs(ax0 - 500));
    // b pinned: unchanged, and specifically NOT dragged toward its target (-500)
    expect(end[2 * b]).toBe(0);
    expect(end[2 * b + 1]).toBe(0);
  });

  it("radial halo: children settle on the ring around a PINNED parent, evenly spaced", () => {
    // isolate the halo: no charge / links / center — only the radial spring (+ collision, which
    // won't fire: 4 children on a radius-20 ring have a 28.3-chord gap > their 20-unit disk sum).
    const g: GraphInput = {
      nodes: [{ id: "P" }, { id: "c0" }, { id: "c1" }, { id: "c2" }, { id: "c3" }],
      edges: [],
    };
    const idx = buildIndex(g);
    const N = 4;
    const collideRadius = 10, ring = 2;      // footprint = collideRadius·1 = 10 → radius = 20
    const radius = collideRadius * ring;
    const parentIndex = new Int32Array(idx.count).fill(-1);
    const angle = new Float32Array(idx.count);
    const pdi = idx.indexOf("P");
    for (let c = 0; c < N; c++) {
      const di = idx.indexOf(`c${c}`);
      parentIndex[di] = pdi;
      angle[di] = (c / N) * 2 * Math.PI;     // 0, 90°, 180°, 270°
    }
    const P: ForceParams = {
      charge: 0, linkDistance: 30, linkStrength: 0, center: [0, 0], centerStrength: 0,
      velocityDecay: 0.4, dt: 1, collideRadius, alphaDecay: 0,   // no cooling — converge to the slot
      radial: { parentIndex, angle, strength: 0.2, ring },
    };
    const k = new ReferenceKernel();
    k.init(g, P, 7);
    k.pin(pdi, 0, 0);                         // parent pinned at origin — the halo tracks it
    k.step(800);
    const pos = k.positions();
    // parent unmoved (the halo is one-directional — it never pushes the parent back)
    expect(pos[2 * pdi]).toBe(0);
    expect(pos[2 * pdi + 1]).toBe(0);
    for (let c = 0; c < N; c++) {
      const di = idx.indexOf(`c${c}`);
      const x = pos[2 * di], y = pos[2 * di + 1];
      expect(Math.hypot(x, y)).toBeGreaterThan(radius * 0.9);
      expect(Math.hypot(x, y)).toBeLessThan(radius * 1.1);
      // settled near its assigned angular slot (wrapped difference < ~11°)
      const want = (c / N) * 2 * Math.PI;
      const d = Math.atan2(Math.sin(Math.atan2(y, x) - want), Math.cos(Math.atan2(y, x) - want));
      expect(Math.abs(d)).toBeLessThan(0.2);
    }
  });

  it("radial strength 0 (and a full bundle) is byte-identical to omitting radial (reduction)", () => {
    const g = ringWithHub();
    const idx = buildIndex(g);
    // a real bundle — hub is every ring node's parent, even angles — but strength 0 gates it entirely.
    const parentIndex = new Int32Array(idx.count).fill(-1);
    const angle = new Float32Array(idx.count);
    const h = idx.indexOf("hub");
    for (let i = 0; i < 12; i++) {
      const di = idx.indexOf(`r${i}`);
      parentIndex[di] = h;
      angle[di] = (i / 12) * 2 * Math.PI;
    }
    const withZero: ForceParams = { ...PARAMS, collideRadius: 8, radial: { parentIndex, angle, strength: 0, ring: 1.4 } };
    const baseline: ForceParams = { ...PARAMS, collideRadius: 8 };
    const a = new ReferenceKernel(); a.init(g, baseline, 42); a.step(150);
    const b = new ReferenceKernel(); b.init(g, withZero, 42); b.step(150);
    expect(Array.from(b.positions())).toEqual(Array.from(a.positions()));
  });

  it("pin holds a node fixed; unpin releases it", () => {
    const k = new ReferenceKernel();
    k.init(ringWithHub(), PARAMS, 1);
    const h = k.indexOf("hub");
    k.pin(h, 100, -50);
    k.step(50);
    let p = k.positions();
    expect(p[2 * h]).toBe(100);
    expect(p[2 * h + 1]).toBe(-50);

    k.unpin(h);
    k.step(50);
    p = k.positions();
    expect(p[2 * h] === 100 && p[2 * h + 1] === -50).toBe(false);   // free to move now
  });
});
