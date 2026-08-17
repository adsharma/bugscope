// Vendored from unstoppable@ec3ef40 — packages/force/src/core/forces.ts — verbatim
import {
  type ForceKernel, type ForceParams, type GraphInput,
  ALPHA_DECAY_DEFAULT, ALPHA_MIN_DEFAULT, ALPHA_TARGET_DEFAULT, ALPHA_DEFAULT,
} from "./types";
import { allocLayout, type Layout } from "./layout";
import { initPositions } from "./init";

// This file is the correctness SPEC, not the fast path — naive O(N²) is fine.
// Every future backend is diffed against these exact formulas.

const EPS = 1e-6;   // min separation clamp — kills the singularity at r→0

// n-body: F = charge·mass_i·mass_j / r² (d3 convention — displacement × inverse
// square, so only r² appears and the ε clamp on r² fully removes the r→0
// singularity, no sqrt). charge<0 repels.
export function applyCharge(L: Layout, p: ForceParams, fx: Float32Array, fy: Float32Array): void {
  const { count, x, y, mass } = L;
  const cmul = p.chargeMul;   // per-node repulsion multiplier (source-scaled), or uniform when absent
  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      const dx = x[j] - x[i], dy = y[j] - y[i];
      let r2 = dx * dx + dy * dy;
      if (r2 < EPS * EPS) r2 = EPS * EPS;
      const base = p.charge * mass[i] * mass[j] / r2;      // signed, per-displacement, sans multiplier
      // Asymmetric: i feels j's multiplier, j feels i's. cmul≡1 ⇒ base·1 === base (exact) ⇒ equal &
      // opposite, byte-identical to the uniform-charge form. charge<0 ⇒ i pushed away from j.
      const wi = cmul ? base * cmul[j] : base;
      const wj = cmul ? base * cmul[i] : base;
      fx[i] += dx * wi; fy[i] += dy * wi;
      fx[j] -= dx * wj; fy[j] -= dy * wj;
    }
  }
}

// link spring via CSR gather: each node walks its adjacency slice. Hooke toward
// linkDistance, mass-biased split (d3): node i takes mass_j/(mass_i+mass_j).
export function applyLink(L: Layout, p: ForceParams, fx: Float32Array, fy: Float32Array): void {
  const { count, x, y, mass, csrOffsets, csrTargets, csrWeights } = L;
  for (let i = 0; i < count; i++) {
    for (let k = csrOffsets[i]; k < csrOffsets[i + 1]; k++) {
      const j = csrTargets[k], w = csrWeights[k];
      const dx = x[j] - x[i], dy = y[j] - y[i];
      let r = Math.sqrt(dx * dx + dy * dy);
      if (r < EPS) r = EPS;
      const bias = mass[j] / (mass[i] + mass[j]);
      const f = p.linkStrength * w * (r - p.linkDistance) * bias;
      fx[i] += f * dx / r; fy[i] += f * dy / r;      // r>rest ⇒ pull toward j
    }
  }
}

// center: linear spring toward params.center.
export function applyCenter(L: Layout, p: ForceParams, fx: Float32Array, fy: Float32Array): void {
  const { count, x, y } = L;
  const cx = p.center[0], cy = p.center[1];
  for (let i = 0; i < count; i++) {
    fx[i] += (cx - x[i]) * p.centerStrength;
    fy[i] += (cy - y[i]) * p.centerStrength;
  }
}

// target well: a per-node spring toward params.forceTarget.positions[i] (the
// graph→timeline MORPH). Mirrors applyCenter's shape (forceX/forceY toward a point),
// but each node has its OWN target in dense-index order. NOT scaled by alpha here —
// integrate() scales the summed fx/fy by the live alpha, so the well cools with
// everything else (correct d3 forceX/forceY behaviour). strength ramps the morph:
// 0 ⇒ inert (organic graph), 1 ⇒ full pull into the timeline arrangement.
// The well is implemented across EVERY live backend: this f32 form (ts-naive +
// ts-bh), the webgpu TSL compute (uStrength + a target storage buffer), and the
// wasm f32 Sim + the Q16 FixedSim/FixedKernel consensus pair (byte-identical). Only
// the retired webgl backend lacks it.
export function applyTarget(L: Layout, p: ForceParams, fx: Float32Array, fy: Float32Array): void {
  const ft = p.forceTarget;
  if (!ft) return;
  const { positions: tgt, strength, strengths } = ft;
  // Global gate only when there's no per-node override — a per-node `strengths` can pull
  // selected nodes even if the global strength is 0.
  if (!strengths && !(strength > 0)) return;
  const { count, x, y, fixed } = L;
  for (let i = 0; i < count; i++) {
    if (fixed[i]) continue;                 // pinned nodes don't get pulled
    const tx = tgt[2 * i], ty = tgt[2 * i + 1];
    if (tx === undefined) continue;         // target array shorter than count → skip
    const s = strengths ? (strengths[i] ?? strength) : strength;
    fx[i] += (tx - x[i]) * s;
    fy[i] += (ty - y[i]) * s;
  }
}

// collision: naive pairwise separation when collideRadius is set. Stage-3 gravity: a per-node
// collideMul lets each node claim a disk of radius rad·mul[i] (its "available space"), so a pair
// separates at rad·mul[i] + rad·mul[j]. collideMul≡1 ⇒ rad·1 + rad·1 === rad·2 (exact) — byte-
// identical to the uniform pair distance.
export function applyCollision(L: Layout, p: ForceParams, fx: Float32Array, fy: Float32Array): void {
  const rad = p.collideRadius;
  const cm = p.collideMul;
  if (!rad && !cm) return;
  const { count, x, y } = L;
  const base = rad ?? 0;
  const uniformMin = base * 2;   // absent-cm fast path (hoisted, matches the legacy scalar form)
  for (let i = 0; i < count; i++) {
    const ri = cm ? base * cm[i] : base;
    for (let j = i + 1; j < count; j++) {
      let dx = x[j] - x[i], dy = y[j] - y[i];
      let r2 = dx * dx + dy * dy;
      if (r2 < EPS * EPS) { dx = EPS; dy = 0; r2 = EPS * EPS; }   // coincident → arbitrary axis
      const min = cm ? ri + base * cm[j] : uniformMin;            // sum of the two disk radii
      if (r2 >= min * min) continue;
      const r = Math.sqrt(r2);
      const f = min - r;                             // overlap → push apart (strength 1)
      const ux = dx / r, uy = dy / r;
      fx[i] -= f * ux; fy[i] -= f * uy;
      fx[j] += f * ux; fy[j] += f * uy;
    }
  }
}

// radial halo (Stage-2 arrangement): a per-node spring pulling each child toward its slot on the
// ring around its parent — parentPos + radius·(cosθ_i, sinθ_i), radius = footprint[parent]·ring,
// footprint = collideRadius·collideMul[parent] (the parent's Stage-3 exclusion disk, so a big node
// haloes its children on a proportionally bigger ring). The parent position x[pi]/y[pi] is read LIVE
// each step, so the halo tracks the MOVING parent — a genuine force, not a static forceTarget. One-
// directional like applyTarget (only the child moves toward its slot; the parent is NOT pushed back)
// and NOT scaled by alpha here — integrate() scales the summed fx/fy by the live alpha. Nodes with no
// radial parent (parentIndex < 0 or === self: top-level/root, or a non-radial parent) get no halo;
// pinned nodes aren't pulled (matches applyTarget). CPU-ONLY, the same boundary as applyCollision
// (not in wasm/webgpu/fixed). strength<=0 or radial absent ⇒ inert (byte-identical reduction).
export function applyRadial(L: Layout, p: ForceParams, fx: Float32Array, fy: Float32Array): void {
  const rad = p.radial;
  if (!rad || !(rad.strength > 0)) return;
  const { parentIndex, angle, strength, ring } = rad;
  const { count, x, y, fixed } = L;
  const base = p.collideRadius ?? 0;
  const cm = p.collideMul;
  for (let i = 0; i < count; i++) {
    if (fixed[i]) continue;                        // pinned nodes don't get pulled
    const pi = parentIndex[i];
    if (pi < 0 || pi === i) continue;              // top-level/root/non-radial-parent ⇒ no halo
    const footprint = base * (cm ? cm[pi] : 1);    // the parent's Stage-3 collision disk
    const radius = footprint * ring;
    const tx = x[pi] + radius * Math.cos(angle[i]);
    const ty = y[pi] + radius * Math.sin(angle[i]);
    fx[i] += (tx - x[i]) * strength;               // one-directional spring toward the ring slot
    fy[i] += (ty - y[i]) * strength;
  }
}

// velocity-Verlet integrate (d3 form): vx += (fx·alpha/mass)·dt; vx *= (1-decay); x += vx·dt.
// The summed force is scaled by the d3 `alpha` energy budget (default 1 = no scaling),
// so as alpha cools 1→0 the layout settles to rest. Pinned nodes don't integrate.
export function integrate(
  L: Layout, p: ForceParams, fx: Float32Array, fy: Float32Array, alpha = 1,
): void {
  const { count, x, y, vx, vy, mass, fixed } = L;
  const damp = 1 - p.velocityDecay;
  for (let i = 0; i < count; i++) {
    if (fixed[i]) { vx[i] = 0; vy[i] = 0; continue; }
    vx[i] = (vx[i] + (fx[i] * alpha / mass[i]) * p.dt) * damp;
    vy[i] = (vy[i] + (fy[i] * alpha / mass[i]) * p.dt) * damp;
    x[i] += vx[i] * p.dt;
    y[i] += vy[i] * p.dt;
  }
}

// The oracle. Phase-2 backends diff their positions() against this after N steps.
export class ReferenceKernel implements ForceKernel {
  private L!: Layout;
  private params!: ForceParams;
  private fx!: Float32Array;
  private fy!: Float32Array;

  // d3-force alpha energy budget (live f32 state, mirrored across every backend).
  private alphaVal = ALPHA_DEFAULT;
  private alphaDecay = ALPHA_DECAY_DEFAULT;
  private alphaMin = ALPHA_MIN_DEFAULT;
  private alphaTarget = ALPHA_TARGET_DEFAULT;
  private settled = false;

  init(graph: GraphInput, params: ForceParams, seed: number): void {
    this.L = allocLayout(graph);
    this.params = params;
    this.fx = new Float32Array(this.L.count);
    this.fy = new Float32Array(this.L.count);
    this.alphaVal = params.alpha ?? ALPHA_DEFAULT;
    this.alphaDecay = params.alphaDecay ?? ALPHA_DECAY_DEFAULT;
    this.alphaMin = params.alphaMin ?? ALPHA_MIN_DEFAULT;
    this.alphaTarget = params.alphaTarget ?? ALPHA_TARGET_DEFAULT;
    this.settled = false;
    initPositions(this.L.count, seed, this.L.x, this.L.y);   // vx/vy start at 0
  }

  step(n = 1): void {
    for (let s = 0; s < n; s++) {
      if (this.alphaVal < this.alphaMin) { this.settled = true; break; }   // parked → rest
      this.alphaVal += (this.alphaTarget - this.alphaVal) * this.alphaDecay; // d3 cooling
      this.fx.fill(0); this.fy.fill(0);
      applyCharge(this.L, this.params, this.fx, this.fy);
      applyLink(this.L, this.params, this.fx, this.fy);
      applyCenter(this.L, this.params, this.fx, this.fy);
      applyTarget(this.L, this.params, this.fx, this.fy);   // morph well (after center, before integrate)
      applyRadial(this.L, this.params, this.fx, this.fy);   // halo pull (after target, before collision)
      applyCollision(this.L, this.params, this.fx, this.fy);
      integrate(this.L, this.params, this.fx, this.fy, this.alphaVal);
    }
  }

  // Live tune — the step loop reads this.params every step, so a partial mutation is
  // instantly live next step. Object.assign leaves omitted fields (center/dt/…) intact.
  // A param change re-warms alpha to full (d3's alpha(1).restart) so the layout re-settles.
  setParams(partial: Partial<ForceParams>): void {
    Object.assign(this.params, partial);
    if (partial.alphaDecay !== undefined) this.alphaDecay = partial.alphaDecay;
    if (partial.alphaMin !== undefined) this.alphaMin = partial.alphaMin;
    if (partial.alphaTarget !== undefined) this.alphaTarget = partial.alphaTarget;
    this.reheatAlpha();
  }

  private reheatAlpha(): void { this.alphaVal = ALPHA_DEFAULT; this.settled = false; }

  // The value alpha decays toward, live — the step loop above reads this.alphaTarget every step,
  // so a change takes effect next step. Unlike setParams it does NOT reheat, which is the whole
  // point: releasing a drag has to hand alpha back to 0 without slamming it to 1 first. It does
  // not wake a parked sim either (neither does d3's alphaTarget — d3 pairs it with .restart());
  // the reheat the drag's FIRST pin performs is what restarts this one. `this.params` is
  // deliberately left alone: the host hands init() its own long-lived params object, and baking a
  // transient drag energy into it would leak into the next kernel built from it.
  setAlphaTarget(target: number): void { this.alphaTarget = target; }

  // Bulk warm seed — see the ForceKernel contract for the full story. Positions are copied in
  // dense index order from an interleaved buffer; every velocity is zeroed (a seeded layout has
  // no history to carry); alpha is set ABSOLUTELY when asked and otherwise untouched; nothing
  // reheats. `settled` is re-derived from the alpha just written rather than forced false, so
  // seeding a cold layout at a cold alpha stays cold and the driver keeps its RAF parked.
  // A buffer shorter than 2*count seeds the bodies it covers and leaves the rest where they are.
  seedPositions(positions: Float32Array, opts?: { alpha?: number }): void {
    const { count, x, y, vx, vy } = this.L;
    const n = Math.min(count, positions.length >> 1);
    for (let i = 0; i < n; i++) { x[i] = positions[2 * i]; y[i] = positions[2 * i + 1]; }
    vx.fill(0); vy.fill(0);
    const a = opts?.alpha;
    if (a === undefined) return;
    this.alphaVal = a;
    this.settled = a < this.alphaMin;
  }

  get alpha(): number { return this.alphaVal; }
  get isSettled(): boolean { return this.settled; }

  positions(): Float32Array {
    const { count, x, y } = this.L;
    const out = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) { out[2 * i] = x[i]; out[2 * i + 1] = y[i]; }
    return out;
  }

  // `reheat` defaults to true — the original behaviour — so the only caller that sees a
  // difference is one that asks for it: a drag re-pinning the SAME node at a new pointer
  // position every frame, which is a position update, not a new perturbation.
  pin(index: number, x: number, y: number, reheat = true): void {
    this.L.fixed[index] = 1;
    this.L.x[index] = x; this.L.y[index] = y;
    this.L.vx[index] = 0; this.L.vy[index] = 0;
    if (reheat) this.reheatAlpha();   // a drag/pin reheats so the layout re-settles around it
  }

  unpin(index: number, reheat = true): void { this.L.fixed[index] = 0; if (reheat) this.reheatAlpha(); }

  dispose(): void { /* SoA buffer is GC'd with the kernel — no external handles */ }

  get count(): number { return this.L.count; }
  get indexOf(): (id: string) => number { return this.L.index.indexOf; }
}
