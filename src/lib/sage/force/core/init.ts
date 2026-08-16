// Vendored from unstoppable@996723a — packages/force/src/core/init.ts — verbatim
import { makePCG } from "./prng";

// van der Corput radical inverse in an integer base — reflect the digits of `i`
// about the radix point. Pure integer/rational ops (NO trig → bit-stable
// cross-platform, unlike d3's cos/sin phyllotaxis).
function vanDerCorput(i: number, base: number): number {
  let f = 1, r = 0, n = i;
  while (n > 0) {
    f /= base;
    r += f * (n % base);
    n = Math.floor(n / base);
  }
  return r;   // in [0,1)
}

// Deterministic initial placement: node i → a 2D Halton point (bases 2 and 3),
// scaled to a box sized ~sqrt(count)·linkDistance and centered on the origin,
// plus a small seeded jitter to break exact colinearity for the integrator.
export function initPositions(
  count: number,
  seed: number,
  x: Float32Array,
  y: Float32Array,
): void {
  const rng = makePCG(seed);
  const span = Math.sqrt(count) * 30;      // 30 ≈ d3 linkDistance
  const half = span / 2;
  const jitter = count > 0 ? span / count : 0;   // sub-cell, vanishes as N grows
  for (let i = 0; i < count; i++) {
    const hx = vanDerCorput(i + 1, 2);     // +1: node 0 avoids the (0,0) corner
    const hy = vanDerCorput(i + 1, 3);
    x[i] = hx * span - half + (rng.float01() - 0.5) * jitter;
    y[i] = hy * span - half + (rng.float01() - 0.5) * jitter;
  }
}
