// Vendored from unstoppable@996723a — packages/force/src/backends/ts/naive.test.ts — verbatim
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
