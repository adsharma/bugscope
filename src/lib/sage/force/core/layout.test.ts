// Vendored from unstoppable@996723a — packages/force/src/core/layout.test.ts — verbatim
import { describe, it, expect } from "vitest";
import { allocLayout } from "./layout";
import type { GraphInput } from "./types";

const g: GraphInput = {
  nodes: [{ id: "a" }, { id: "b" }, { id: "c" }],
  edges: [{ source: "a", target: "b" }, { source: "b", target: "c" }],
};

describe("allocLayout", () => {
  it("sub-views a single ArrayBuffer for every SoA field", () => {
    const L = allocLayout(g);
    for (const v of [L.x, L.y, L.vx, L.vy, L.mass, L.csrOffsets, L.csrTargets, L.csrWeights, L.fixed]) {
      expect(v.buffer).toBe(L.buffer);
    }
  });

  it("sizes buffers to the contract", () => {
    const L = allocLayout(g);
    expect(L.count).toBe(3);
    expect(L.x.length).toBe(3);
    expect(L.csrOffsets.length).toBe(4);        // count+1
    expect(L.csrTargets.length).toBe(4);        // 2*E
    expect(L.csrWeights.length).toBe(4);
    expect(L.fixed.length).toBe(3);
  });

  it("sets mass = 1 + degree (d3 convention)", () => {
    const L = allocLayout(g);
    const b = L.index.indexOf("b");             // degree 2
    const a = L.index.indexOf("a");             // degree 1
    expect(L.mass[b]).toBe(3);
    expect(L.mass[a]).toBe(2);
  });
});
