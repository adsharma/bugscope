// Vendored from unstoppable@996723a — packages/force/src/core/prng.ts — verbatim
// PCG-XSH-RR 32-bit — the Wikipedia "Permuted congruential generator" reference
// variant (64-bit state, single fixed increment). State math is BigInt masked to
// 64 bits so a later Rust `u64` port is byte-identical. No Math.random anywhere.

export interface PCG32 {
  nextU32(): number;    // uniform 32-bit
  float01(): number;    // nextU32() / 2**32, in [0,1)
}

const MUL = 6364136223846793005n;      // canonical PCG multiplier
const INC = 1442695040888963407n;      // canonical odd increment (fixed stream)
const MASK64 = (1n << 64n) - 1n;

// Seeding follows the reference `pcg32_init(seed)`: state = seed + increment,
// then discard one step. Reference vectors for seed=42 (cross-validated against
// the official pcg_basic C output) live in prng.test.ts.
export function makePCG(seed: number | bigint): PCG32 {
  let state = (BigInt(seed) + INC) & MASK64;
  state = (state * MUL + INC) & MASK64;            // init discards first output

  function nextU32(): number {
    const x = state;
    const count = Number(x >> 59n);                // top 5 bits pick the rotation
    state = (state * MUL + INC) & MASK64;
    const xorshifted = Number(((x ^ (x >> 18n)) >> 27n) & 0xffffffffn);
    return ((xorshifted >>> count) | (xorshifted << ((-count) & 31))) >>> 0;
  }

  return { nextU32, float01: () => nextU32() / 4294967296 };
}
