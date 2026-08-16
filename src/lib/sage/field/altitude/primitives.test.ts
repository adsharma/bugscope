// Vendored from unstoppable@996723a — packages/field/src/altitude/primitives.test.ts — verbatim
import { describe, it, expect } from "vitest";
import { presence, alloc, approach } from "./primitives";

describe("presence", () => {
  it("is 0 at and below lo", () => {
    expect(presence(0, 10, 0)).toBe(0);
    expect(presence(0, 10, -5)).toBe(0);
  });

  it("is 1 at and above hi", () => {
    expect(presence(0, 10, 10)).toBe(1);
    expect(presence(0, 10, 15)).toBe(1);
  });

  it("is 0.5 at the midpoint", () => {
    expect(presence(0, 10, 5)).toBe(0.5);
  });

  it("matches the exact hermite value at the quarter-point", () => {
    expect(presence(0, 1, 0.25)).toBe(0.15625);
  });

  it("clamps outside the band", () => {
    expect(presence(4, 8, -100)).toBe(0);
    expect(presence(4, 8, 100)).toBe(1);
  });

  it("degenerate lo===hi is a hard step: 1 at/above lo, 0 below lo", () => {
    expect(presence(5, 5, 5)).toBe(1);   // at lo → step fires
    expect(presence(5, 5, 4)).toBe(0);   // below lo
    expect(presence(5, 5, 6)).toBe(1);   // above lo
  });

  it("an inverted band (lo > hi) flips the roll — matches the raw hermite formula", () => {
    // lo=10, hi=0: t = (x - lo) / (hi - lo) runs 1→0 as x runs lo→hi, so presence
    // DECREASES as x increases — the documented quirk, preserved from the old code.
    const t = (2 - 10) / (0 - 10);
    const expected = t * t * (3 - 2 * t);
    expect(presence(10, 0, 2)).toBeCloseTo(expected, 10);
    // Equivalently: the inverted band is the complement of the normal band.
    expect(presence(10, 0, 2)).toBeCloseTo(1 - presence(0, 10, 2), 10);
  });
});

describe("alloc", () => {
  it("returns basis*k below the ceiling", () => {
    expect(alloc(10, 1, 260)).toBe(10);
  });

  it("clamps to the ceiling above it", () => {
    expect(alloc(10, 50, 260)).toBe(260); // basis*k = 500 > max
  });

  it("is exact at the knee (basis*k === max)", () => {
    expect(alloc(10, 26, 260)).toBe(260); // basis*k = 260, exactly the ceiling
  });
});

describe("approach", () => {
  it("takes one EMA step toward the target", () => {
    expect(approach(0, 10, 0.25)).toBe(2.5);
  });

  it("lands exactly on target when ease=1", () => {
    expect(approach(5, 20, 1)).toBe(20);
  });

  it("holds current when ease=0", () => {
    expect(approach(5, 20, 0)).toBe(5);
  });
});
