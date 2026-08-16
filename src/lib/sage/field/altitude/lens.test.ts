// Vendored from unstoppable@996723a — packages/field/src/altitude/lens.test.ts — verbatim
import { describe, it, expect } from "vitest";
import { resolveAltitude, settleTarget, drillTarget, stratumTarget, type ZoomLens } from "./lens";
import { presence } from "./primitives";

// The real /force shape, quirks included: card's hard step (5) sits BELOW the
// dots band [10, 16] — each stratum's presence is evaluated independently.
const FORCE_SHAPED: ZoomLens = {
  strata: [
    { id: "clusters", enter: 0 },
    { id: "dots", enter: 10, fade: 1.6 },
    { id: "card", enter: 5 },
    { id: "full", enter: 120 },
  ],
};

// A clean ascending ladder for promotion/transition/settle assertions.
const LADDER: ZoomLens = {
  strata: [
    { id: "a", enter: 0 },
    { id: "b", enter: 10, fade: 1.6 },
    { id: "c", enter: 40 },
    { id: "d", enter: 120 },
  ],
};

describe("resolveAltitude — presences", () => {
  it("base stratum is 1 everywhere, even when its enter exceeds x", () => {
    const lens: ZoomLens = { strata: [{ id: "base", enter: 50 }, { id: "up", enter: 100 }] };
    expect(resolveAltitude(lens, 0).presences.base).toBe(1);
  });

  it("evaluates each stratum independently (the kCard-below-band quirk)", () => {
    const { presences } = resolveAltitude(FORCE_SHAPED, 7);
    expect(presences.card).toBe(1);  // hard step at 5 already fired…
    expect(presences.dots).toBe(0);  // …while the dots band [10,16] hasn't begun
  });

  it("rolls the hermite across a smooth band", () => {
    // band [10,16], x=11.5 → t=0.25 → the known hermite quarter-point
    expect(resolveAltitude(FORCE_SHAPED, 11.5).presences.dots).toBe(0.15625);
    expect(resolveAltitude(FORCE_SHAPED, 10).presences.dots).toBe(0);
    expect(resolveAltitude(FORCE_SHAPED, 16).presences.dots).toBe(1);
  });

  it("hard-step strata flip exactly at enter", () => {
    expect(resolveAltitude(FORCE_SHAPED, 4).presences.card).toBe(0);
    expect(resolveAltitude(FORCE_SHAPED, 5).presences.card).toBe(1);
    expect(resolveAltitude(FORCE_SHAPED, 119).presences.full).toBe(0);
    expect(resolveAltitude(FORCE_SHAPED, 120).presences.full).toBe(1);
  });
});

describe("resolveAltitude — active", () => {
  it("promotes up the ladder as x climbs", () => {
    expect(resolveAltitude(LADDER, 0).active).toBe("a");
    expect(resolveAltitude(LADDER, 13).active).toBe("a");   // mid-band: b not yet fully present
    expect(resolveAltitude(LADDER, 16).active).toBe("b");
    expect(resolveAltitude(LADDER, 40).active).toBe("c");
    expect(resolveAltitude(LADDER, 119).active).toBe("c");
    expect(resolveAltitude(LADDER, 120).active).toBe("d");
  });
});

describe("resolveAltitude — transition", () => {
  it("is null on plateaus", () => {
    expect(resolveAltitude(LADDER, 0).transition).toBeNull();
    expect(resolveAltitude(LADDER, 16).transition).toBeNull();
    expect(resolveAltitude(LADDER, 40).transition).toBeNull();
  });

  it("reports the crossfading pair with its p inside a smooth band", () => {
    const t = resolveAltitude(LADDER, 12).transition;
    expect(t).toEqual({ from: "a", to: "b", p: presence(10, 16, 12) });
    expect(t!.p).toBeGreaterThan(0);
    expect(t!.p).toBeLessThan(1);
  });

  it("hard-step crossings never produce a transition", () => {
    // card's step at 5 fires with dots still absent — no pair is mid-crossfade.
    expect(resolveAltitude(FORCE_SHAPED, 7).transition).toBeNull();
  });
});

describe("settleTarget", () => {
  it("is null on a plateau", () => {
    expect(settleTarget(LADDER, 5)).toBeNull();
    expect(settleTarget(LADDER, 20)).toBeNull();
  });

  it("settles back to the band bottom below the midpoint", () => {
    expect(settleTarget(LADDER, 12)).toBe(10); // band [10,16], mid 13
  });

  it("commits forward to the band top at and past the midpoint", () => {
    expect(settleTarget(LADDER, 13)).toBe(16);
    expect(settleTarget(LADDER, 14)).toBe(16);
  });

  it("an all-hard-step lens settles nowhere", () => {
    const hard: ZoomLens = { strata: [{ id: "a", enter: 0 }, { id: "b", enter: 10 }, { id: "c", enter: 40 }] };
    for (const x of [0, 5, 10, 25, 40, 100]) expect(settleTarget(hard, x)).toBeNull();
  });
});

describe("drillTarget", () => {
  it("reproduces the force drill constant: enter·fade·factor", () => {
    expect(drillTarget(FORCE_SHAPED, "dots")).toBeCloseTo(25.6, 10); // 10 · 1.6 · 1.6
  });

  it("treats a hard-step stratum as fade 1", () => {
    expect(drillTarget(FORCE_SHAPED, "card")).toBe(8); // 5 · 1 · 1.6
  });

  it("throws on an unknown stratum id", () => {
    expect(() => drillTarget(FORCE_SHAPED, "nope")).toThrow(/unknown stratum/);
  });
});

// LADDER's plateaus (hard-cut past each band, unambiguous `active`): a=0, b=20
// (past top 16), c=50 (past top 40), d=150 (past top 120, no ceiling above it).
describe("stratumTarget", () => {
  it("steps UP from a plateau to the geometric-midpoint x of the next band", () => {
    expect(stratumTarget(LADDER, 0, 1)).toBe(Math.sqrt(16 * 40));   // a → b: sqrt(top_b · enter_c)
    expect(stratumTarget(LADDER, 20, 1)).toBe(Math.sqrt(40 * 120)); // b → c: sqrt(top_c · enter_d)
    expect(stratumTarget(LADDER, 50, 1)).toBe(120 * 1.5);           // c → d: top stratum's own top·1.5
  });

  it("steps DOWN from a plateau to the base (1×) or the geometric-midpoint below", () => {
    expect(stratumTarget(LADDER, 150, -1)).toBe(Math.sqrt(40 * 120)); // d → c
    expect(stratumTarget(LADDER, 50, -1)).toBe(Math.sqrt(16 * 40));   // c → b
    expect(stratumTarget(LADDER, 20, -1)).toBe(1);                    // b → a: base IS home
  });

  it("base target is exactly 1 (home), asserted as its own case", () => {
    expect(stratumTarget(LADDER, 20, -1)).toBe(1);
  });

  it("asserts one geometric-midpoint value exactly", () => {
    expect(stratumTarget(LADDER, 0, 1)).toBe(8 * Math.sqrt(10)); // sqrt(16·40) === sqrt(640) === 8√10
  });

  it("from mid-band (a→b, x=12): up COMPLETES the crossing onto b; down RETREATS to a (home)", () => {
    const t = resolveAltitude(LADDER, 12).transition;
    expect(t).not.toBeNull(); // sanity: 12 really is inside the crossfade
    expect(stratumTarget(LADDER, 12, 1)).toBe(Math.sqrt(16 * 40)); // from "from"=a, +1 → b's plateau (never skips b)
    expect(stratumTarget(LADDER, 12, -1)).toBe(1);                 // from "to"=b, −1 → a = the base = home
  });

  it("clamps at both ends of the ladder → null", () => {
    expect(stratumTarget(LADDER, 0, -1)).toBeNull();   // already base, can't go lower
    expect(stratumTarget(LADDER, 150, 1)).toBeNull();  // already top, can't go higher
  });

  // 2026-07-09 root-collapse: plateau(0) (stepping DOWN into the base stratum)
  // used to be hardcoded to 1× — correct only when nothing sits between the base
  // and home. A lens with a real stratum just above the base (e.g. /music's
  // root↔clusters collapse band, strata[1].enter well below 1) must land HALFWAY
  // to that stratum's enter instead, or the step would overshoot past it.
  const SHALLOW: ZoomLens = {
    strata: [
      { id: "a", enter: 0 },
      { id: "b", enter: 0.35, fade: 1.3 },
      { id: "c", enter: 2.2 },
    ],
  };

  it("plateau(0): LADDER's strata[1].enter=10 → min(1, 5) = 1 — UNCHANGED from the old hardcoded 1×", () => {
    expect(stratumTarget(LADDER, 20, -1)).toBe(1); // b → a
  });

  it("plateau(0): a shallow strata[1].enter (< 2) resolves BELOW 1× — the real zoomed-out plateau", () => {
    // past b's own band top (0.35*1.3=0.455), below c's hard-step (2.2) → active="b"
    expect(stratumTarget(SHALLOW, 1, -1)).toBe(0.175); // min(1, 0.35/2) = 0.175
  });
});
