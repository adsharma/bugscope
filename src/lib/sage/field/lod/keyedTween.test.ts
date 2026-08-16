// Vendored from unstoppable@996723a — packages/field/src/lod/keyedTween.test.ts — deviations: the
// three `successorOf` cases at the bottom, covering deviation (2) in keyedTween.ts. Everything
// above them is verbatim, and they are additive: the legacy spatial behaviour they bracket is the
// same behaviour those verbatim tests assert.
import { describe, it, expect } from "vitest";
import { KeyedTweenLayer, type TweenTarget } from "./keyedTween";

// Shared reconcile knobs — small ease so the EMA math is easy to hand-check.
const EASE = 0.2;
const opts = (over: Partial<Parameters<KeyedTweenLayer["reconcile"]>[1]> = {}) => ({
  ease: EASE,
  adoptRadius: 100,
  mergeRadius: 100,
  exitRadius: 0.5,
  ...over,
});
const t = (key: string, x: number, y: number, radius = 5, count = 1): TweenTarget =>
  ({ key, x, y, radius, count });

// Look up a sprite in the current `live` list by key (undefined if absent).
const find = (layer: KeyedTweenLayer, key: string) => layer.live.find((s) => s.key === key);

describe("KeyedTweenLayer", () => {
  it("ENTER born at its own centroid when nothing is exiting (no origin-fly)", () => {
    const L = new KeyedTweenLayer();
    L.reconcile([t("A", 5, 7, 3, 1)], opts());
    expect(L.live.length).toBe(1);
    const a = find(L, "A")!;
    // Born at (5,7) with target (5,7) → the ease is a no-op; it sits ON its centroid.
    expect(a.x).toBeCloseTo(5, 10);
    expect(a.y).toBeCloseTo(7, 10);
    expect(a.radius).toBeCloseTo(3, 10);
    expect(a.count).toBeCloseTo(1, 10);
    expect(a.seen).toBe(true);
  });

  it("ENTER adopts the nearest EXITING sprite and is born at ITS position", () => {
    const L = new KeyedTweenLayer();
    // Frame 1: settle "A" at (0,0).
    L.reconcile([t("A", 0, 0)], opts());
    expect(find(L, "A")!.x).toBeCloseTo(0, 10);

    // Frame 2: "A" vanishes, "B" appears at (1,0). B adopts the exiting A (at 0,0)
    // and is born there, then eases 20% toward its own centroid (1,0) → 0.2. Without
    // adoption it would be born at 1 with target 1 → stay at 1.
    L.reconcile([t("B", 1, 0)], opts());
    const b = find(L, "B")!;
    expect(b.x).toBeCloseTo(0 + (1 - 0) * EASE, 10); // 0.2 — carried out from the parent
    expect(b.seen).toBe(true);
  });

  it("ENTER does NOT adopt when the exiting sprite is outside adoptRadius", () => {
    const L = new KeyedTweenLayer();
    L.reconcile([t("A", 0, 0)], opts());
    // B far from A; adoptRadius too small to reach → genuine enter at own centroid.
    L.reconcile([t("B", 50, 0)], opts({ adoptRadius: 1, mergeRadius: 1 }));
    const b = find(L, "B")!;
    expect(b.x).toBeCloseTo(50, 10); // born at 50, target 50 → no travel
  });

  it("UPDATE eases the sprite toward a moved target (EMA)", () => {
    const L = new KeyedTweenLayer();
    L.reconcile([t("A", 0, 0, 5, 3)], opts());     // settle at (0,0)
    L.reconcile([t("A", 10, 0, 5, 3)], opts());    // target jumps to (10,0)
    expect(find(L, "A")!.x).toBeCloseTo(2, 10);    // 0 + (10-0)*0.2
    L.reconcile([t("A", 10, 0, 5, 3)], opts());    // hold target
    expect(find(L, "A")!.x).toBeCloseTo(3.6, 10);  // 2 + (10-2)*0.2
  });

  it("UPDATE eases count toward the target (badge tween, no jump)", () => {
    const L = new KeyedTweenLayer();
    L.reconcile([t("A", 0, 0, 5, 10)], opts());
    L.reconcile([t("A", 0, 0, 5, 20)], opts());
    expect(find(L, "A")!.count).toBeCloseTo(12, 10); // 10 + (20-10)*0.2
  });

  it("EXIT travels toward its nearest LIVE successor while fading", () => {
    const L = new KeyedTweenLayer();
    // Frame 1: A at (0,0), B at (10,0) both present.
    L.reconcile([t("A", 0, 0), t("B", 10, 0)], opts());
    // Frame 2: A vanishes; B remains. A retargets toward B's target (10,0) and fades.
    L.reconcile([t("B", 10, 0)], opts({ mergeRadius: 20 }));
    const a = find(L, "A")!;
    expect(a.x).toBeCloseTo(2, 10);          // 0 + (10-0)*0.2 — sliding into B
    expect(a.radius).toBeCloseTo(4, 10);     // 5 + (0-5)*0.2 — shrinking
    expect(a.seen).toBe(false);              // no badge for a merge traveller
    expect(find(L, "B")!.seen).toBe(true);
  });

  it("EXIT fades in place when no successor is within mergeRadius", () => {
    const L = new KeyedTweenLayer();
    L.reconcile([t("A", 0, 0), t("B", 10, 0)], opts());
    // Small mergeRadius → A has no reachable successor: it fades where it stands.
    L.reconcile([t("B", 10, 0)], opts({ mergeRadius: 1 }));
    const a = find(L, "A")!;
    expect(a.x).toBeCloseTo(0, 10);      // no travel
    expect(a.radius).toBeCloseTo(4, 10); // still shrinking toward 0
  });

  it("DELETE a vanished sprite once its eased radius drops below exitRadius", () => {
    const L = new KeyedTweenLayer();
    L.reconcile([t("A", 0, 0, 5, 1)], opts()); // radius 5
    // Reconcile with A absent until it fades out: 5·0.8ⁿ < 0.5 ⇒ n ≥ 11 frames.
    let framesUntilGone = 0;
    for (let i = 0; i < 50; i++) {
      L.reconcile([], opts());
      framesUntilGone++;
      if (!find(L, "A")) break;
    }
    expect(find(L, "A")).toBeUndefined();
    expect(L.live.length).toBe(0);
    // 5·0.8¹⁰ ≈ 0.537 (kept), 5·0.8¹¹ ≈ 0.429 (deleted) → gone on the 11th frame.
    expect(framesUntilGone).toBe(11);
  });

  it("a live (seen) sprite is NEVER deleted even below exitRadius", () => {
    const L = new KeyedTweenLayer();
    // Tiny resting radius, kept present every frame → below exitRadius but seen.
    for (let i = 0; i < 20; i++) L.reconcile([t("A", 0, 0, 0.1, 1)], opts());
    const a = find(L, "A")!;
    expect(a).toBeDefined();
    expect(a.radius).toBeCloseTo(0.1, 6); // eased down to its resting radius, still alive
    expect(a.seen).toBe(true);
  });

  it("preserves stable insertion order across frames (draw-index stability)", () => {
    const L = new KeyedTweenLayer();
    L.reconcile([t("A", 0, 0), t("B", 100, 0), t("C", 200, 0)], opts());
    // New key "D" appended; existing keys keep their slots.
    L.reconcile([t("A", 0, 0), t("B", 100, 0), t("C", 200, 0), t("D", 300, 0)], opts());
    expect(L.live.map((s) => s.key)).toEqual(["A", "B", "C", "D"]);
  });

  it("clear() drops all sprite state (next enter has no adoption source)", () => {
    const L = new KeyedTweenLayer();
    L.reconcile([t("A", 0, 0)], opts());
    expect(L.live.length).toBe(1);
    L.clear();
    expect(L.live.length).toBe(0);
    // A fresh key near the old A's position must NOT adopt (state was reset) — it is
    // born at its own centroid, proving no stale exiting sprite survived clear().
    L.reconcile([t("B", 1, 0)], opts());
    expect(find(L, "B")!.x).toBeCloseTo(1, 10);
  });

  it("live is a reused reference, refilled each reconcile", () => {
    const L = new KeyedTweenLayer();
    L.reconcile([t("A", 0, 0)], opts());
    const first = L.live;
    L.reconcile([t("A", 0, 0)], opts());
    expect(L.live).toBe(first); // no per-frame array allocation
  });

  // --- DEVIATION (2): successorOf --------------------------------------------------------
  it("EXIT travels into its NAMED successor even when another live sprite is nearer", () => {
    const L = new KeyedTweenLayer();
    // A exits. "near" sits 1 unit away, "far" 100 units away — the spatial merge would pick "near"
    // every time, and the consumer says the true successor is "far".
    L.reconcile([t("A", 0, 0), t("near", 1, 0), t("far", 100, 0)], opts());
    L.reconcile([t("near", 1, 0), t("far", 100, 0)], opts({ successorOf: () => "far" }));
    const a = find(L, "A")!;
    expect(a.x).toBeCloseTo(0 + (100 - 0) * EASE, 10); // 20 — sliding into "far"
    expect(a.seen).toBe(false);
  });

  it("EXIT fades in place when successorOf names nobody, whatever mergeRadius says", () => {
    const L = new KeyedTweenLayer();
    L.reconcile([t("A", 0, 0), t("B", 1, 0)], opts());
    // A huge mergeRadius would merge A into B on the spatial path; the named answer is null.
    L.reconcile([t("B", 1, 0)], opts({ mergeRadius: 1000, successorOf: () => null }));
    const a = find(L, "A")!;
    expect(a.x).toBeCloseTo(0, 10);      // no travel
    expect(a.radius).toBeCloseTo(4, 10); // still shrinking toward 0
  });

  it("without the option the spatial merge is exactly as it was", () => {
    const L = new KeyedTweenLayer();
    L.reconcile([t("A", 0, 0), t("near", 1, 0), t("far", 100, 0)], opts());
    L.reconcile([t("near", 1, 0), t("far", 100, 0)], opts());
    expect(find(L, "A")!.x).toBeCloseTo(0 + (1 - 0) * EASE, 10); // 0.2 — into the NEAREST
  });
});
