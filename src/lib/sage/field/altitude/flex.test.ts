// Vendored from unstoppable@996723a — packages/field/src/altitude/flex.test.ts — deviations:
// (1) the "P2 EXTENSION" describe block at the bottom covers bugscope's sySign deviation (see
//     flex.ts header); everything above it is verbatim.
import { describe, it, expect } from "vitest";
import { FlexSet, type FlexFrame, type FlexParams } from "./flex";
import { approach, presence } from "./primitives";

// The pure competition — no DOM, no three. World coords map to screen via
// sx = pos[2i]·k + tx; with k=1, tx=ty=0 a node's world position IS its screen
// position, and a 100×100 viewport centers at (50, 50).
const P = (over: Partial<FlexParams> = {}): FlexParams => ({
  basisWorld: 10, fadeLo: 6, fadeHi: 18, maxPx: 260, budget: 10, promotePerFrame: 10, ...over,
});

const F = (over: Partial<FlexFrame> & { pos: Float32Array; n: number; params: FlexParams }): FlexFrame => ({
  k: 1, tx: 0, ty: 0, width: 100, height: 100, ...over,
});

describe("FlexSet — scalars", () => {
  it("clamps alloc at maxPx; target = alloc·roll = maxPx above the band", () => {
    const fx = new FlexSet();
    fx.resize(1);
    fx.step(F({ pos: new Float32Array([0.5, 0.5]), n: 1, k: 100, params: P() })); // basis·k = 1000 > 260
    expect(fx.alloc).toBe(260);
    expect(fx.target).toBe(260); // presence(6,18,260) === 1
  });

  it("target = alloc·roll inside the presence band", () => {
    const fx = new FlexSet();
    fx.resize(1);
    fx.step(F({ pos: new Float32Array([50, 50]), n: 1, k: 1, params: P() })); // a = 10
    expect(fx.alloc).toBe(10);
    expect(fx.target).toBeCloseTo(10 * presence(6, 18, 10), 10);
  });

  it("below fadeLo → roll 0 → target 0 → nothing admitted (fresh set)", () => {
    const fx = new FlexSet();
    fx.resize(1);
    fx.step(F({ pos: new Float32Array([50, 50]), n: 1, k: 0.5, params: P() })); // a = 5 < fadeLo 6
    expect(fx.target).toBe(0);
    expect(fx.liveCount).toBe(0);
    expect(fx.active.length).toBe(0);
  });
});

describe("FlexSet — sticky", () => {
  // node0 = challenger A, node1 = incumbent B. Both on y=50 so d = (sx-50)².
  const params = P({ budget: 1, sticky: 0.7 });

  const seedB = (fx: FlexSet) =>
    // step 1: A off-screen (sx 200, culled), B at sx 60 → B is the sole winner.
    fx.step(F({ pos: new Float32Array([200, 50, 60, 50]), n: 2, params }));

  it("incumbent survives a marginally-closer challenger (within the sticky factor)", () => {
    const fx = new FlexSet();
    fx.resize(2);
    seedB(fx);
    expect(fx.isLive(1)).toBe(true);
    // step 2: A at sx 59 (d 81), B at sx 60 (d 100 → sticky 70). 70 < 81 → B holds.
    fx.step(F({ pos: new Float32Array([59, 50, 60, 50]), n: 2, params }));
    expect(fx.isLive(1)).toBe(true);
    expect(fx.isLive(0)).toBe(false);
    expect(fx.liveCount).toBe(1);
  });

  it("incumbent loses to a clearly-closer challenger", () => {
    const fx = new FlexSet();
    fx.resize(2);
    seedB(fx);
    // step 2: A at sx 51 (d 1) vs B sticky 70 → A wins.
    fx.step(F({ pos: new Float32Array([51, 50, 60, 50]), n: 2, params }));
    expect(fx.isLive(0)).toBe(true);
    expect(fx.isLive(1)).toBe(false);
  });
});

describe("FlexSet — budget", () => {
  it("admits exactly budget candidates, nearest-center first", () => {
    const fx = new FlexSet();
    fx.resize(5);
    // sx = 50,55,60,65,70 → d = 0,25,100,225,400 → nearest two are node0, node1.
    fx.step(F({ pos: new Float32Array([50, 50, 55, 50, 60, 50, 65, 50, 70, 50]), n: 5, params: P({ budget: 2 }) }));
    expect(fx.liveCount).toBe(2);
    expect(fx.isLive(0)).toBe(true);
    expect(fx.isLive(1)).toBe(true);
    expect(fx.isLive(2)).toBe(false);
    expect(fx.isLive(3)).toBe(false);
    expect(fx.isLive(4)).toBe(false);
  });
});

describe("FlexSet — promote gating", () => {
  it("stages never-warm admissions at promotePerFrame; warm ones flow freely next step", () => {
    const fx = new FlexSet();
    fx.resize(4);
    const warm = new Set<number>(); // the caller's "compiled" set
    const pos = new Float32Array([50, 50, 55, 50, 60, 50, 65, 50]); // all in view, distinct d
    const frame = () => F({ pos, n: 4, params: P({ budget: 10, promotePerFrame: 2 }), isWarm: (i) => warm.has(i) });

    fx.step(frame()); // all cold → only 2 admitted (nearest: node0, node1)
    expect(fx.liveCount).toBe(2);
    expect(fx.isLive(0)).toBe(true);
    expect(fx.isLive(1)).toBe(true);
    for (const i of fx.active) warm.add(i); // caller "compiles" the admitted

    fx.step(frame()); // node0,1 warm (free); node2,3 cold → both fit the 2 slots
    expect(fx.liveCount).toBe(4);
  });
});

describe("FlexSet — easing", () => {
  it("a live side converges toward target on the EMA 0.25 trajectory", () => {
    const fx = new FlexSet();
    fx.resize(1);
    // fadeLo 0, fadeHi 5, basis 10, k 20 → a = min(200, 200) = 200, roll = 1 → target 200.
    const params = P({ basisWorld: 10, fadeLo: 0, fadeHi: 5, maxPx: 200 });
    const frame = () => F({ pos: new Float32Array([2.5, 2.5]), n: 1, k: 20, params }); // screen (50,50)
    fx.step(frame());
    expect(fx.sideOf(0)).toBe(approach(0, 200, 0.25)); // 50
    fx.step(frame());
    expect(fx.sideOf(0)).toBe(approach(50, 200, 0.25)); // 87.5
    fx.step(frame());
    expect(fx.sideOf(0)).toBe(approach(87.5, 200, 0.25)); // 115.625
  });

  it("a dropped side decays toward 0 and leaves active when it falls below 0.5", () => {
    const fx = new FlexSet();
    fx.resize(1);
    // basis 2, k 1 → a = 2, roll 1 → target 2. One live step: side = approach(0,2,.25) = 0.5.
    const params = P({ basisWorld: 2, fadeLo: 0, fadeHi: 1 });
    fx.step(F({ pos: new Float32Array([50, 50]), n: 1, k: 1, params })); // in view → live
    expect(fx.sideOf(0)).toBe(0.5);
    expect(fx.isLive(0)).toBe(true);
    expect([...fx.active]).toContain(0);
    // now off-screen (culled) → not live → ease toward 0: 0.5 → 0.375 (< 0.5) → leaves active.
    fx.step(F({ pos: new Float32Array([1000, 50]), n: 1, k: 1, params }));
    expect(fx.sideOf(0)).toBe(0.375);
    expect(fx.isLive(0)).toBe(false);
    expect(fx.active.length).toBe(0);
  });
});

describe("FlexSet — covered", () => {
  it("is false while side < alloc − 0.5, true at/above", () => {
    const fx = new FlexSet();
    fx.resize(1);
    // a = 2, target 2 → side climbs 0.5, 0.875, 1.15625, 1.3671875, 1.525… ; threshold alloc−0.5 = 1.5
    const params = P({ basisWorld: 2, fadeLo: 0, fadeHi: 1 });
    const frame = () => F({ pos: new Float32Array([50, 50]), n: 1, k: 1, params });
    for (let s = 0; s < 4; s++) fx.step(frame()); // side = 1.3671875 < 1.5
    expect(fx.covered(0)).toBe(false);
    fx.step(frame()); // side = 1.525… ≥ 1.5
    expect(fx.covered(0)).toBe(true);
  });

  it("degenerate alloc 0: every side (≥ −0.5) reads covered", () => {
    const fx = new FlexSet();
    fx.resize(1);
    fx.step(F({ pos: new Float32Array([50, 50]), n: 1, k: 0, params: P() })); // a = 0
    expect(fx.alloc).toBe(0);
    expect(fx.covered(0)).toBe(true); // sideOf 0 ≥ −0.5
  });
});

describe("FlexSet — resize", () => {
  it("resets sides + live, and a step after resize works", () => {
    const fx = new FlexSet();
    fx.resize(2);
    fx.step(F({ pos: new Float32Array([50, 50, 55, 50]), n: 2, params: P() }));
    expect(fx.liveCount).toBeGreaterThan(0);
    fx.resize(3);
    expect(fx.liveCount).toBe(0);
    expect(fx.active.length).toBe(0);
    expect(fx.sideOf(0)).toBe(0);
    expect(fx.sideOf(2)).toBe(0);
    fx.step(F({ pos: new Float32Array([50, 50, 55, 50, 60, 50]), n: 3, params: P() }));
    expect(fx.liveCount).toBe(3);
  });

  it("handles resize(0) — a step is a no-op", () => {
    const fx = new FlexSet();
    fx.resize(0);
    fx.step(F({ pos: new Float32Array(0), n: 0, params: P() }));
    expect(fx.liveCount).toBe(0);
    expect(fx.active.length).toBe(0);
  });
});

describe("FlexSet — zero-allocation steady state", () => {
  it("returns the SAME active array reference across identical steps", () => {
    const fx = new FlexSet();
    fx.resize(2);
    const pos = new Float32Array([50, 50, 55, 50]);
    const params = P({ budget: 5 });
    fx.step(F({ pos, n: 2, params }));
    const ref1 = fx.active;
    expect(ref1.length).toBe(2); // both live — a meaningful (non-empty) draw set
    fx.step(F({ pos, n: 2, params }));
    const ref2 = fx.active;
    expect(ref2).toBe(ref1); // pooled: no per-step reallocation of the draw set
    expect(ref2.length).toBe(2);
  });
});

describe("FlexSet — viewport cull", () => {
  it("an off-screen node never goes live even with budget to spare", () => {
    const fx = new FlexSet();
    fx.resize(2);
    // node0 off-screen (sx 1000, culled); node1 at center; budget 10.
    fx.step(F({ pos: new Float32Array([1000, 50, 50, 50]), n: 2, params: P({ budget: 10 }) }));
    expect(fx.isLive(0)).toBe(false);
    expect(fx.isLive(1)).toBe(true);
    expect(fx.liveCount).toBe(1);
  });
});

describe("FlexSet — v1 per-node allocation (basisMul)", () => {
  // Two co-located candidates; node0 claims 3× the basis of node1. Its card must allocate
  // (and, once eased, grow) proportionally bigger — the "card matches claimed territory" tie.
  const pos = new Float32Array([48, 50, 52, 50]);

  it("basisMul scales each node's alloc/target independently", () => {
    const fx = new FlexSet();
    fx.resize(2);
    const params = P({ budget: 10 });
    fx.step(F({ pos, n: 2, params, basisMul: new Float32Array([3, 1]) }));
    // node0: basis 10·3 = 30 → alloc 30; node1: basis 10 → alloc 10.
    expect(fx.allocOf(0)).toBe(30);
    expect(fx.allocOf(1)).toBe(10);
    // both live (budget 10); node0's eased target is 3× node1's.
    expect(fx.isLive(0)).toBe(true);
    expect(fx.isLive(1)).toBe(true);
    // step to near-settled and confirm node0's side stays ~3× node1's.
    for (let s = 0; s < 60; s++) fx.step(F({ pos, n: 2, params, basisMul: new Float32Array([3, 1]) }));
    expect(fx.sideOf(0)).toBeGreaterThan(fx.sideOf(1) * 2.5);
    expect(fx.covered(0)).toBe(true); // grew to its own (bigger) alloc, not the uniform one
  });

  it("basisMul ≡ 1 is identical to omitting it (v0 reduction)", () => {
    const params = P({ budget: 10 });
    const uni = new FlexSet(); uni.resize(2);
    const one = new FlexSet(); one.resize(2);
    for (let s = 0; s < 30; s++) {
      uni.step(F({ pos, n: 2, params }));
      one.step(F({ pos, n: 2, params, basisMul: new Float32Array([1, 1]) }));
    }
    expect(one.sideOf(0)).toBe(uni.sideOf(0));
    expect(one.sideOf(1)).toBe(uni.sideOf(1));
    expect(one.allocOf(0)).toBe(uni.allocOf(0));
  });

  it("a node too small at its own basis is not admitted (per-node presence gate)", () => {
    const fx = new FlexSet();
    fx.resize(2);
    // fadeLo 6: node1 basis 10·0.4 = 4 (< fadeLo → roll 0 → target 0); node0 basis 10 → visible.
    fx.step(F({ pos, n: 2, params: P({ budget: 10 }), basisMul: new Float32Array([1, 0.4]) }));
    expect(fx.isLive(0)).toBe(true);
    expect(fx.isLive(1)).toBe(false);
  });
});

describe("FlexSet — Phase-1 parent-open gate (disclosure)", () => {
  // node0 = parent (top-level: self-parent), node1 = child of node0. Both on-screen; budget 10, so
  // absent any gate BOTH compete. parentIndex[0]=0 (self ⇒ never gated), parentIndex[1]=0.
  const pos = new Float32Array([48, 50, 52, 50]);
  const parentIndex = new Int32Array([0, 0]);
  const params = P({ budget: 10 });

  it("parent closed ⇒ child never admitted; a self-parent top-level node still competes", () => {
    const fx = new FlexSet();
    fx.resize(2);
    const open = new Uint8Array([0, 0]); // node0 (the parent) is closed
    fx.step(F({ pos, n: 2, params, parentIndex, open }));
    expect(fx.isLive(0)).toBe(true);  // self-parent (0===0) ⇒ ungated top-level
    expect(fx.isLive(1)).toBe(false); // parent closed ⇒ gated out of candidacy
    // a closed subtree costs nothing and never blooms, even after many steps
    for (let s = 0; s < 30; s++) fx.step(F({ pos, n: 2, params, parentIndex, open }));
    expect(fx.isLive(1)).toBe(false);
    expect(fx.sideOf(1)).toBe(0); // never eased up
  });

  it("parent open ⇒ child competes", () => {
    const fx = new FlexSet();
    fx.resize(2);
    const open = new Uint8Array([1, 0]); // node0 (the parent) open; node1's own flag is irrelevant
    fx.step(F({ pos, n: 2, params, parentIndex, open }));
    expect(fx.isLive(0)).toBe(true);
    expect(fx.isLive(1)).toBe(true); // parent open ⇒ ungated
  });

  it("absent open ⇒ byte-identical to omitting the gate (the /music path: anchors, no openAt)", () => {
    // baseline: no gate fields. variant: parentIndex present but `open` UNDEFINED (graphHasAnchors
    // true, openActive false). The gate needs BOTH arrays, so it can never fire — sides must match.
    const base = new FlexSet(); base.resize(2);
    const variant = new FlexSet(); variant.resize(2);
    for (let s = 0; s < 40; s++) {
      base.step(F({ pos, n: 2, params }));
      variant.step(F({ pos, n: 2, params, parentIndex })); // open omitted
    }
    expect(variant.sideOf(0)).toBe(base.sideOf(0));
    expect(variant.sideOf(1)).toBe(base.sideOf(1));
    expect(variant.isLive(1)).toBe(base.isLive(1));
  });

  it("absent both parentIndex and open ⇒ byte-identical (the /force path)", () => {
    const base = new FlexSet(); base.resize(2);
    const variant = new FlexSet(); variant.resize(2);
    const open = new Uint8Array([1, 1]);
    for (let s = 0; s < 40; s++) {
      base.step(F({ pos, n: 2, params }));
      variant.step(F({ pos, n: 2, params, open })); // open present but parentIndex omitted ⇒ no gate
    }
    expect(variant.sideOf(0)).toBe(base.sideOf(0));
    expect(variant.sideOf(1)).toBe(base.sideOf(1));
  });
});

// ---------------------------------------------------------------------------------------------
// P2 EXTENSION (bugscope, not vendored): `sySign` — the screen-convention Y fold that lets a
// caller feed flex RAW WORLD positions (GraphView adopting the display cache straight into `pos`,
// O(1), no per-node copy) while landing on the exact same y axis a pre-flipped `[x, y·ySign]`
// array produced. Safe because `pos[2i+1]·sySign·k + ty` IS `(y·ySign)·k + ty` — the identical
// expression, bit-exact for ±1 — asserted below as byte-identical `sideOf` trajectories. (NOT a
// symmetry claim: the y cull band is asymmetric; a flip without compensating ty changes
// candidacy and ranking.)
// ---------------------------------------------------------------------------------------------
describe("FlexSet — sySign (world-positions Y fold)", () => {
  // viewport 100×100 centred at (50,50); k=1, tx=ty=0 (the F() fixture) → world coords are screen.
  const world = new Float32Array([40, 30, 50, 60, 55, 45]); // node0, node1, node2
  const params = P({ budget: 2 });

  it("raw positions + sySign -1 reproduce the pre-flipped [x, y·ySign] array exactly", () => {
    const fxFlip = new FlexSet(); fxFlip.resize(3);
    const fxRaw = new FlexSet(); fxRaw.resize(3);
    const flipped = new Float32Array([40, -30, 50, -60, 55, -45]); // y·(−1)
    for (let s = 0; s < 40; s++) {
      fxFlip.step(F({ pos: flipped, n: 3, params }));
      fxRaw.step(F({ pos: world, n: 3, params, sySign: -1 }));
    }
    for (let i = 0; i < 3; i++) {
      expect(fxRaw.isLive(i)).toBe(fxFlip.isLive(i));
      expect(fxRaw.sideOf(i)).toBe(fxFlip.sideOf(i));
    }
  });

  it("sySign absent is byte-identical to sySign 1 (the vendored verbatim default)", () => {
    const base = new FlexSet(); base.resize(3);
    const one = new FlexSet(); one.resize(3);
    for (let s = 0; s < 20; s++) {
      base.step(F({ pos: world, n: 3, params }));
      one.step(F({ pos: world, n: 3, params, sySign: 1 }));
    }
    expect(one.sideOf(0)).toBe(base.sideOf(0));
    expect(one.sideOf(1)).toBe(base.sideOf(1));
    expect(one.sideOf(2)).toBe(base.sideOf(2));
  });
});
