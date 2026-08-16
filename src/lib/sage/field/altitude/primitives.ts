// Vendored from unstoppable@996723a — packages/field/src/altitude/primitives.ts — verbatim
// primitives.ts — the altitude primitives, named. Pure, three-free: allocation
// resolves px from zoom, presence rolls a smooth 0→1 across a band, approach
// eases toward a target. ForceCanvas and ShaderField wire these into their
// tweens; nothing here knows about tiles, meshes, or any renderer.

/** Hermite presence 0→1 as x crosses [lo, hi]. Degenerate lo===hi → hard step (snap).
 *  Preserves the inverted-band quirk (lo>hi flips the roll). */
export function presence(lo: number, hi: number, x: number): number {
  if (hi === lo) return x >= lo ? 1 : 0; // the ONE behavior fix (was NaN at x===lo)
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

/** flex v0 allocation: px for one node at zoom k. v1 replaces basis·k with negotiated
 *  space + the max-end hop; the per-node signature is the seam. */
export function alloc(basis: number, k: number, max: number): number {
  return Math.min(max, basis * k);
}

/** The temporal half: one EMA step toward target (names the SCALE_EASE math). */
export function approach(current: number, target: number, ease: number): number {
  return current + (target - current) * ease;
}
