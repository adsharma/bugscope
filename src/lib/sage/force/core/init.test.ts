// Vendored from unstoppable@996723a — packages/force/src/core/init.test.ts — verbatim
import { describe, it, expect } from "vitest";
import { initPositions } from "./init";

function place(count: number, seed: number) {
  const x = new Float32Array(count), y = new Float32Array(count);
  initPositions(count, seed, x, y);
  return { x, y };
}

describe("initPositions", () => {
  it("is bit-for-bit reproducible for the same (count, seed)", () => {
    const a = place(64, 1234);
    const b = place(64, 1234);
    expect(Array.from(a.x)).toEqual(Array.from(b.x));
    expect(Array.from(a.y)).toEqual(Array.from(b.y));
  });

  it("differs with the seed", () => {
    const a = place(64, 1);
    const b = place(64, 2);
    expect(Array.from(a.x)).not.toEqual(Array.from(b.x));
  });

  it("produces finite, non-degenerate coordinates (no NaN, no all-identical)", () => {
    const { x, y } = place(50, 7);
    for (let i = 0; i < 50; i++) {
      expect(Number.isFinite(x[i])).toBe(true);
      expect(Number.isFinite(y[i])).toBe(true);
    }
    expect(new Set(Array.from(x)).size).toBeGreaterThan(1);
    expect(new Set(Array.from(y)).size).toBeGreaterThan(1);
  });
});
