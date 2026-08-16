// Vendored from unstoppable@996723a — packages/force/src/core/graph.test.ts — verbatim
import { describe, it, expect } from "vitest";
import { buildIndex, buildCSR } from "./graph";
import type { GraphInput } from "./types";

// reconstruct the undirected neighbour set of node i from CSR
function neighbours(csr: ReturnType<typeof buildCSR>, i: number): Set<number> {
  const s = new Set<number>();
  for (let k = csr.offsets[i]; k < csr.offsets[i + 1]; k++) s.add(csr.targets[k]);
  return s;
}

describe("buildIndex", () => {
  it("assigns dense indices in sorted-id order", () => {
    const idx = buildIndex({ nodes: [{ id: "c" }, { id: "a" }, { id: "b" }], edges: [] });
    expect(idx.ids).toEqual(["a", "b", "c"]);
    expect(idx.indexOf("a")).toBe(0);
    expect(idx.indexOf("c")).toBe(2);
    expect(idx.indexOf("zzz")).toBe(-1);
  });

  it("is invariant to node input order", () => {
    const a = buildIndex({ nodes: [{ id: "x" }, { id: "y" }, { id: "z" }], edges: [] });
    const b = buildIndex({ nodes: [{ id: "z" }, { id: "x" }, { id: "y" }], edges: [] });
    expect(a.ids).toEqual(b.ids);
  });

  it("collapses duplicate ids", () => {
    const idx = buildIndex({ nodes: [{ id: "a" }, { id: "a" }, { id: "b" }], edges: [] });
    expect(idx.count).toBe(2);
  });
});

describe("buildCSR", () => {
  const g: GraphInput = {
    nodes: [{ id: "a" }, { id: "b" }, { id: "c" }],
    edges: [{ source: "a", target: "b" }, { source: "b", target: "c" }],
  };

  it("round-trips edges as undirected adjacency", () => {
    const idx = buildIndex(g);
    const csr = buildCSR(g, idx);
    const [a, b, c] = [idx.indexOf("a"), idx.indexOf("b"), idx.indexOf("c")];
    expect(csr.edgeCount).toBe(2);
    expect(csr.targets.length).toBe(4);          // 2*E, both directions
    expect(neighbours(csr, a)).toEqual(new Set([b]));
    expect(neighbours(csr, b)).toEqual(new Set([a, c]));
    expect(neighbours(csr, c)).toEqual(new Set([b]));
    expect(Array.from(csr.degree)).toEqual([1, 2, 1]);
  });

  it("drops self-loops and collapses parallel edges (summing weight)", () => {
    const idx = buildIndex(g);
    const csr = buildCSR(
      { nodes: g.nodes, edges: [
        { source: "a", target: "a" },                       // self-loop → dropped
        { source: "a", target: "b", weight: 2 },
        { source: "b", target: "a", weight: 3 },            // parallel (reversed)
      ] },
      idx,
    );
    expect(csr.edgeCount).toBe(1);
    const k = csr.offsets[idx.indexOf("a")];
    expect(csr.weights[k]).toBe(5);              // 2 + 3
  });

  it("is invariant to edge input order (byte-identical CSR)", () => {
    const idx = buildIndex(g);
    const c1 = buildCSR({ nodes: g.nodes, edges: [
      { source: "a", target: "b" }, { source: "c", target: "b" }, { source: "b", target: "c" },
    ] }, idx);
    const c2 = buildCSR({ nodes: g.nodes, edges: [
      { source: "b", target: "c" }, { source: "b", target: "a" }, { source: "c", target: "b" },
    ] }, idx);
    expect(Array.from(c1.offsets)).toEqual(Array.from(c2.offsets));
    expect(Array.from(c1.targets)).toEqual(Array.from(c2.targets));
    expect(Array.from(c1.weights)).toEqual(Array.from(c2.weights));
  });

  it("ignores edges referencing unknown nodes", () => {
    const idx = buildIndex(g);
    const csr = buildCSR({ nodes: g.nodes, edges: [{ source: "a", target: "ghost" }] }, idx);
    expect(csr.edgeCount).toBe(0);
  });
});
