// Vendored from unstoppable@996723a — packages/field/src/altitude/flex.ts — deviations:
// (1) FlexFrame.sySign?: number — a screen-convention Y multiplier folded into the gather's
//     projection (`sy = pos[2i+1]·sySign·k + ty`). Absent ⇒ 1, byte-identical to upstream. It
//     exists so a caller can feed RAW WORLD positions (aliasing a display cache, O(1), no
//     per-node flip copy) and land on exactly the axis a pre-flipped [x, y·ySign] array with the
//     SAME ty produced: the two are the SAME EXPRESSION evaluated in the same order — an
//     algebraic identity, NOT a symmetry argument. (The y cull band [-cullM, h+cullM] is not
//     symmetric, and sySign=-1 vs 1 over the same positions changes both candidacy and ranking —
//     probed. The identity is also only bit-exact because ±1 negation is exact in f32.)
//     UPSTREAM CANDIDATE for unstoppable/packages/field/src/altitude/flex.ts.
// flex.ts — flex v0: the per-node screen-space allocation competition, lifted
// three-free out of ShaderField. Given a zoom k and node screen positions, each
// step resolves ONE allocation (px), rolls its presence, gathers the in-view
// candidates, caps them to a budget nearest viewport-center (sticky toward last
// step's live set), stages never-warm admissions at promotePerFrame/step, then
// EMA-eases every tracked side toward its target (live) or 0 (demoting). The
// renderer reads `active` (the indices to draw), `sideOf`, `covered`, and the
// alloc/target scalars — nothing here knows about meshes, materials, or three.
// v1 replaces `basis·k` with per-node negotiated space; the seam is deliberate.
import { alloc, approach, presence } from "./primitives";

export interface FlexParams {
  basisWorld: number; fadeLo: number; fadeHi: number; maxPx: number;
  budget: number; promotePerFrame: number;
  sticky?: number;   // live-set score discount (multiplied into d²); default 0.7
  ease?: number;     // per-frame EMA on sides; default 0.25
  cullM?: number;    // viewport cull margin px; default 60
}

export interface FlexFrame {
  pos: Float32Array; n: number; k: number; tx: number; ty: number;
  /** Screen-convention Y multiplier folded into the gather (default 1). flex's projection is
   *  `sx = pos[2i]·k + tx, sy = pos[2i+1]·k + ty`; a caller feeding RAW WORLD positions (as
   *  GraphView's hot path does, adopting the display cache straight into `pos` with no per-node
   *  copy) passes `sySign: affine.ySign` so the y axis lands in viewport space exactly as the
   *  pre-flipped `[x, y·ySign]` array did. Absent ⇒ 1, byte-identical to the vendored verbatim.
   *  Why it is safe: `pos[2i+1]·sySign·k + ty` over raw y IS `(y·ySign)·k + ty` over a
   *  pre-flipped array — the same expression in the same order, bit-exact because ±1 negation is
   *  exact in f32. It is NOT a symmetry argument: the y cull band [-cullM, h+cullM] is not
   *  symmetric, and flipping y without compensating ty changes candidacy AND ranking (probed). */
  sySign?: number;
  width: number; height: number;
  params: FlexParams;
  /** Warmup gate for promotePerFrame staging: true = this index needs NO warmup
   *  (already compiled/loaded). At most promotePerFrame NOT-warm indices are
   *  admitted per step; overflow is skipped (retried next step). Default: all warm. */
  isWarm?(i: number): boolean;
  /** v1 per-node allocation (dense index order): each index's basis is basisWorld·basisMul[i],
   *  so a node claiming more space draws a proportionally BIGGER card (its target side + the
   *  presence roll are per-node). Absent (or shorter than n) ⇒ the uniform basisWorld for every
   *  node — byte-identical to v0. Pairs naturally with ForceParams.collideMul (claimed territory
   *  → card size), but it's just a per-node multiplier; any source works. */
  basisMul?: Float32Array;
  /** Phase-1 disclosure gate (dense index order, PAIRED with `open`): `parentIndex[i]` = i's
   *  immediate parent's index (self ⇒ top-level, never gated). A child is a card candidate ONLY
   *  when its parent is open — the gather loop skips i whose parent exists, isn't itself, and is
   *  closed (`open[parentIndex[i]] === 0`). Absent (either array) ⇒ ungated, byte-identical to
   *  omitting them. Threaded exactly like `basisMul`. */
  parentIndex?: Int32Array;
  /** Phase-1 openness flags (dense index order): `open[j]` = 1 iff node j discloses its children
   *  this frame. Read only through `parentIndex` above (see its note). Absent ⇒ no gating. */
  open?: Uint8Array;
}

const STICKY = 0.7;      // live nodes keep their slot unless clearly beaten
const SCALE_EASE = 0.25; // per-frame EMA toward the side target
const CULL_M = 60;       // px slop around the viewport for candidacy

export class FlexSet {
  private sides = new Float32Array(0);        // eased side (px) per index — persistent across steps
  private live = new Set<number>();           // indices live THIS step
  private prevLive = new Set<number>();       // …and last step (sticky source); the two are SWAPPED, never re-`new`ed
  private activeArr: number[] = [];           // pooled draw set (side ≥ 0.5 OR live) — a STABLE reference
  private procStamp = new Int32Array(0);      // "eased this step" generation stamp — dedupes prev-active ∪ new-live
  private procTag = 0;
  private pool: Array<{ i: number; d: number }> = []; // candidate scratch — grows only, slots overwritten each step
  private _alloc = 0;
  private _target = 0;
  // v1 per-node allocation: filled by an O(n) pass in step() when a basisMul is supplied.
  // allocs[i] = full alloc for i (presence-normalisation + covered); targets[i] = its eased goal.
  // f64 (like the uniform scalar `_alloc`/`_target`) so basisMul≡1 reduces EXACTLY to v0 — an f32
  // store would truncate the ease target and drift ~1e-7/step off the uniform path.
  private allocs = new Float64Array(0);
  private targets = new Float64Array(0);
  private perNode = false;   // did THIS step run per-node? (allocOf/covered fall back to _alloc if not)

  /** Graph change: realloc/zero the side + stamp arrays, clear live + active. */
  resize(n: number): void {
    const m = Math.max(0, n | 0);
    this.sides = new Float32Array(m);
    this.procStamp = new Int32Array(m);
    this.allocs = new Float64Array(m);
    this.targets = new Float64Array(m);
    this.perNode = false;
    this.procTag = 0;
    this.live.clear();
    this.prevLive.clear();
    this.activeArr.length = 0;
    this._alloc = 0;
    this._target = 0;
    // `pool` persists (index-agnostic scratch — slots are rewritten every step).
  }

  get alloc(): number { return this._alloc; }
  get target(): number { return this._target; }
  get active(): ReadonlyArray<number> { return this.activeArr; }
  /** Live-set size — the metric the /spike HUD's "live" readout carries. */
  get liveCount(): number { return this.live.size; }

  isLive(i: number): boolean { return this.live.has(i); }
  sideOf(i: number): number { return i >= 0 && i < this.sides.length ? this.sides[i] : 0; }
  /** Node i's full allocation (px) — per-node in v1, else the uniform base. Callers normalise a
   *  card's bloom by side/allocOf(i) so every card fades in relative to its OWN target size. */
  allocOf(i: number): number {
    return this.perNode && i >= 0 && i < this.allocs.length ? this.allocs[i] : this._alloc;
  }
  /** The underlay-drop rule: the tile has grown to (near) its full allocation. */
  covered(i: number): boolean { return this.sideOf(i) >= this.allocOf(i) - 0.5; }

  step(f: FlexFrame): void {
    const p = f.params;
    const sticky = p.sticky ?? STICKY;
    const ease = p.ease ?? SCALE_EASE;
    const cullM = p.cullM ?? CULL_M;
    const { pos, k, tx, ty, width, height, sySign = 1 } = f;
    const n = Math.min(f.n, this.sides.length);
    const bmul = f.basisMul && f.basisMul.length >= n ? f.basisMul : undefined;
    this.perNode = !!bmul;
    // Phase-1 disclosure: the paired parent/open arrays (gate below). Read once, like `bmul`.
    const parentIndex = f.parentIndex;
    const open = f.open;

    // ── scalars: allocation → tile-side TARGET. The BASE (uniform basisWorld) — the v0 path +
    //    the _alloc/_target readout + the dot-radius datum. ──
    const a = alloc(p.basisWorld, k, p.maxPx);
    const roll = presence(p.fadeLo, p.fadeHi, a);
    const target = a * roll;
    this._alloc = a;
    this._target = target;

    // ── v1: per-node negotiation. One O(n) pass (into preallocated arrays — zero alloc) rolls
    //    presence PER NODE at its own basisWorld·basisMul[i]; `gate` is the max target (the
    //    "anything visible?" gather guard). Absent basisMul ⇒ this block is skipped and every
    //    site below reads the uniform `target`, byte-identical to v0. ──
    let gate = target;
    if (bmul) {
      gate = 0;
      for (let i = 0; i < n; i++) {
        const ai = alloc(p.basisWorld * bmul[i], k, p.maxPx);
        const ti = ai * presence(p.fadeLo, p.fadeHi, ai);
        this.allocs[i] = ai; this.targets[i] = ti;
        if (ti > gate) gate = ti;
      }
    }

    // ── swap the live sets: last step's `live` becomes `prevLive` (the sticky
    //    source); the freed set is cleared to hold this step's live. Zero alloc. ──
    const swap = this.prevLive;
    this.prevLive = this.live;
    this.live = swap;
    this.live.clear();

    // ── gather in-view candidates, sticky toward last step, into the pool ──
    const ccx = width / 2, ccy = height / 2;
    let cn = 0;
    if (gate >= 0.5) {
      for (let i = 0; i < n; i++) {
        if (bmul && this.targets[i] < 0.5) continue;   // v1: too small to draw at its own basis yet
        if (parentIndex && open && parentIndex[i] >= 0 && parentIndex[i] !== i && open[parentIndex[i]] === 0) continue; // Phase 1: parent closed ⇒ child not a candidate
        const sx = pos[2 * i] * k + tx, sy = pos[2 * i + 1] * sySign * k + ty;
        if (sx < -cullM || sx > width + cullM || sy < -cullM || sy > height + cullM) continue;
        const dx = sx - ccx, dy = sy - ccy;
        let d = dx * dx + dy * dy;
        if (this.prevLive.has(i)) d *= sticky; // keep your slot unless clearly beaten
        let slot = this.pool[cn];
        if (slot === undefined) { slot = { i: 0, d: 0 }; this.pool[cn] = slot; }
        slot.i = i; slot.d = d;
        cn++;
      }
    }

    // ── budget cap: nearest-center wins. Sort only when OVER budget (below it the
    //    source keeps gather order). Stale pool tail is pushed to +∞ so it can
    //    never sort into the kept prefix. ──
    let keep = cn;
    if (cn > p.budget) {
      for (let s = cn; s < this.pool.length; s++) this.pool[s].d = Infinity;
      this.pool.sort((x, y) => x.d - y.d);
      keep = p.budget;
    }

    // ── promote staging: at most promotePerFrame never-warm admissions per step;
    //    overflow is skipped (retried next step). Admitted = this step's live set. ──
    let warmups = 0;
    for (let s = 0; s < keep; s++) {
      const i = this.pool[s].i;
      const needsWarmup = !(f.isWarm?.(i) ?? true);
      if (needsWarmup && warmups >= p.promotePerFrame) continue; // next step's problem
      if (needsWarmup) warmups++;
      this.live.add(i);
    }

    // ── ease every tracked side (prev-active ∪ new-live) toward target|0, and
    //    rebuild `active` IN PLACE (stable ref). A side that eased < 0.5 and isn't
    //    live drops out of active; its side value stays put until it's live again. ──
    const tag = ++this.procTag;
    const act = this.activeArr;
    const prevLen = act.length;
    let w = 0;
    for (let r = 0; r < prevLen; r++) {
      const i = act[r];
      this.procStamp[i] = tag;
      const isLive = this.live.has(i);
      // live nodes ease toward their OWN target (per-node in v1, else the uniform `target`);
      // demoting nodes ease toward 0. bmul-absent collapses this to the exact v0 expression.
      const s = approach(this.sides[i], isLive ? (bmul ? this.targets[i] : target) : 0, ease);
      this.sides[i] = s;
      if (s >= 0.5 || isLive) act[w++] = i; // w ≤ r → in-place compaction is safe
    }
    for (const i of this.live) {
      if (this.procStamp[i] === tag) continue; // already eased in the prev-active pass
      this.sides[i] = approach(this.sides[i], bmul ? this.targets[i] : target, ease);
      act[w++] = i; // live → always active
    }
    act.length = w;
  }
}
