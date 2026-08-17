// Vendored from unstoppable@ec3ef40 — packages/force/src/backends/ts/naive.test.ts — verbatim
import { describe, it, expect } from "vitest";
import { NaiveKernel } from "./naive";
import { ReferenceKernel } from "../../core/forces";
import type { ForceParams, GraphInput } from "../../core/types";

const PARAMS: ForceParams = {
  charge: -30, linkDistance: 30, linkStrength: 1,
  center: [0, 0], centerStrength: 0.05, velocityDecay: 0.6, dt: 1,
};

function ringWithHub(): GraphInput {
  const n = 12;
  const nodes = [{ id: "hub" }, ...Array.from({ length: n }, (_, i) => ({ id: `r${i}` }))];
  const edges: Array<{ source: string; target: string }> = [];
  for (let i = 0; i < n; i++) {
    edges.push({ source: `r${i}`, target: `r${(i + 1) % n}` });
    edges.push({ source: "hub", target: `r${i}` });
  }
  return { nodes, edges };
}

describe("NaiveKernel", () => {
  // The naive backend must BE the oracle, byte-for-byte — it is the fallback and
  // the correctness anchor, so any drift from ReferenceKernel is a regression.
  it("is byte-identical to ReferenceKernel for the same (graph, seed, ticks)", () => {
    const ref = new ReferenceKernel(); ref.init(ringWithHub(), PARAMS, 42); ref.step(150);
    const nai = new NaiveKernel(); nai.init(ringWithHub(), PARAMS, 42); nai.step(150);
    expect(Array.from(nai.positions())).toEqual(Array.from(ref.positions()));
  });

  it("is deterministic across two independent runs", () => {
    const a = new NaiveKernel(); a.init(ringWithHub(), PARAMS, 7); a.step(200);
    const b = new NaiveKernel(); b.init(ringWithHub(), PARAMS, 7); b.step(200);
    expect(Array.from(a.positions())).toEqual(Array.from(b.positions()));
  });
});

// The drag + warm-start seams land ONCE, in ReferenceKernel, and NaiveKernel inherits them —
// so the thing worth asserting is that no one has quietly overridden one of them here. Same
// standard as the test above: byte-for-byte, because this backend IS the spec.
describe("NaiveKernel — drag + warm-start seams", () => {
  it("is byte-identical to ReferenceKernel through pin(false)/unpin(false), setAlphaTarget and seedPositions", () => {
    const settled = new ReferenceKernel(); settled.init(ringWithHub(), PARAMS, 3); settled.step(400);
    const seed = settled.positions();

    const ref = new ReferenceKernel(); ref.init(ringWithHub(), PARAMS, 42);
    const nai = new NaiveKernel(); nai.init(ringWithHub(), PARAMS, 42);
    for (const k of [ref, nai]) {
      k.step(20);                       // give both a history to overwrite
      k.seedPositions(seed, { alpha: 0.4 });
      k.setAlphaTarget(0.3);
      k.pin(0, 12, -34, false);
      k.unpin(0, false);
      k.step(150);
    }
    expect(Array.from(nai.positions())).toEqual(Array.from(ref.positions()));
    expect(nai.alpha).toBe(ref.alpha);
    expect(nai.isSettled).toBe(ref.isSettled);
  });
});
