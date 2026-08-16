// Vendored from unstoppable@996723a — packages/force/src/core/prng.test.ts — verbatim
import { describe, it, expect } from "vitest";
import { makePCG } from "./prng";

// Reference vectors: PCG-XSH-RR with multiplier 6364136223846793005 and the
// fixed increment 1442695040888963407, seeded `state = 42 + inc; step()`.
// Cross-validated against the OFFICIAL pcg_basic C output — an independent
// limb-based (no-BigInt) reimplementation reproduces pcg_basic's published
// `pcg32_srandom_r(&rng, 42, 54)` vectors (0xa15c02b7, 0x7b47f409, …), then the
// same proven code emits the constants below for the fixed-increment variant.
const SEED42: number[] = [
  0xc2f57bd6, 0x6b07c4a9, 0x72b7b29b, 0x44215383,
  0xf5af5ead, 0x68beb632, 0xcbc7312c, 0xd5efc7d7,
];

describe("makePCG (PCG-XSH-RR)", () => {
  it("matches the reference vectors for seed 42", () => {
    const g = makePCG(42);
    for (const want of SEED42) expect(g.nextU32() >>> 0).toBe(want);
  });

  it("number seed and equal bigint seed agree", () => {
    const a = makePCG(7), b = makePCG(7n);
    for (let i = 0; i < 16; i++) expect(a.nextU32()).toBe(b.nextU32());
  });

  it("emits 32-bit unsigned integers", () => {
    const g = makePCG(1);
    for (let i = 0; i < 1000; i++) {
      const u = g.nextU32();
      expect(Number.isInteger(u)).toBe(true);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThanOrEqual(0xffffffff);
    }
  });

  it("float01 stays in [0,1)", () => {
    const g = makePCG(99);
    for (let i = 0; i < 1000; i++) {
      const f = g.float01();
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThan(1);
    }
  });
});
