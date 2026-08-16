// Vendored from unstoppable@996723a — packages/field/src/lod/cluster2d.ts — deviations: EXTRACTION.
// `nearestWithin` (and only it) is lifted VERBATIM out of cluster2d.ts, which bugscope does not
// vendor: the rest of that file is the grid clusterer behind semantic zoom, which this app has no
// use for (its clustering comes from the Rust backend). keyedTween.ts is the sole consumer here,
// and it imports the helper from this file instead of from cluster2d — the one documented
// deviation in the vendored keyedTween.ts.
//
// The function body below is character-for-character the original (cluster2d.ts:~57-72), doc
// comment included. Nothing was added, removed or renamed.

/**
 * Index of the point nearest (x, y) whose world distance is STRICTLY within `r`,
 * or -1 if none. O(points.length) — callers keep the point set tiny (a handful of
 * cells transitioning per frame during a zoom), never N. Three-free so the sprite
 * merge-ghost adoption (ForceCanvas Phase 3) can reuse it without pulling in three.
 * Squared-distance compare, no sqrt.
 */
export function nearestWithin(
  points: ArrayLike<{ x: number; y: number }>,
  x: number,
  y: number,
  r: number,
): number {
  let best = -1;
  let bestD2 = r * r;
  for (let i = 0; i < points.length; i++) {
    const dx = points[i].x - x;
    const dy = points[i].y - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) { bestD2 = d2; best = i; }
  }
  return best;
}
