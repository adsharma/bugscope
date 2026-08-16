// Vendored from unstoppable@996723a — packages/field/src/lod/cluster2d.test.ts — deviations: the
// `nearestWithin` describe block only (the rest of that suite covers clusterByGrid2D / packCell /
// membersInCell / GridClusterer, none of which bugscope vendors), and its import rewritten from
// `./cluster2d` to `./nearest`. Every assertion is unchanged.
import { describe, it, expect } from "vitest";
import { nearestWithin } from "./nearest";

describe("nearestWithin", () => {
  const pts = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 0, y: 5 },
  ];

  it("returns the index of the nearest point within radius", () => {
    // (1,1) is closest to pts[0] (d≈1.41), inside r=3.
    expect(nearestWithin(pts, 1, 1, 3)).toBe(0);
    // (9,1) is closest to pts[1].
    expect(nearestWithin(pts, 9, 1, 3)).toBe(1);
    // (0,4) is closest to pts[2] (d=1) over pts[0] (d=4).
    expect(nearestWithin(pts, 0, 4, 3)).toBe(2);
  });

  it("returns -1 when nothing is strictly within r", () => {
    expect(nearestWithin(pts, 50, 50, 3)).toBe(-1);
    // Exactly on the boundary (d===r) is NOT within (strict <): pts[1] at d=10.
    expect(nearestWithin(pts, 20, 0, 10)).toBe(-1);
  });

  it("returns -1 for an empty point set", () => {
    expect(nearestWithin([], 0, 0, 100)).toBe(-1);
  });

  it("picks the strictly-nearest when several are in range", () => {
    // r=100 covers all three; (2,0) is nearest pts[0].
    expect(nearestWithin(pts, 2, 0, 100)).toBe(0);
    // (6,0) sits between pts[0] (d=6) and pts[1] (d=4) → pts[1].
    expect(nearestWithin(pts, 6, 0, 100)).toBe(1);
  });
});
