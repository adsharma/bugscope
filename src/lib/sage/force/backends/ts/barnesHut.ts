// Vendored from unstoppable@996723a — packages/force/src/backends/ts/barnesHut.ts — verbatim
import {
  type ForceKernel, type ForceParams, type GraphInput,
  ALPHA_DECAY_DEFAULT, ALPHA_MIN_DEFAULT, ALPHA_TARGET_DEFAULT, ALPHA_DEFAULT,
} from "../../core/types";
import { allocLayout, type Layout } from "../../core/layout";
import { initPositions } from "../../core/init";
import { applyLink, applyCenter, applyTarget, applyRadial, applyCollision, integrate } from "../../core/forces";
import { QuadTree } from "../../core/quadtree";

// Identical to the oracle (ReferenceKernel) in EVERY step except the charge term:
// the O(N²) `applyCharge` is replaced by the Barnes-Hut `QuadTree.accumulateCharge`
// (O(N log N)). link / center / collision / integrate / init / pin are the core
// primitives verbatim, so the only divergence from naive is the charge
// approximation (theta, default 0.9). The tree is rebuilt from live positions each
// step; its typed-array pools persist across steps (no per-step object alloc).
export class BarnesHutKernel implements ForceKernel {
  private L!: Layout;
  private params!: ForceParams;
  private fx!: Float32Array;
  private fy!: Float32Array;
  private tree = new QuadTree();

  // d3-force alpha energy budget — identical semantics to the oracle (ReferenceKernel).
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
    initPositions(this.L.count, seed, this.L.x, this.L.y);   // same deterministic start
  }

  step(n = 1): void {
    for (let s = 0; s < n; s++) {
      if (this.alphaVal < this.alphaMin) { this.settled = true; break; }   // parked → rest
      this.alphaVal += (this.alphaTarget - this.alphaVal) * this.alphaDecay; // d3 cooling
      this.fx.fill(0); this.fy.fill(0);
      this.tree.build(this.L, this.params.chargeMul);   // per-node charge multiplier folds into wmass
      this.tree.accumulateCharge(this.L, this.params, this.fx, this.fy);   // ← the only swap
      applyLink(this.L, this.params, this.fx, this.fy);
      applyCenter(this.L, this.params, this.fx, this.fy);
      applyTarget(this.L, this.params, this.fx, this.fy);   // morph well (after center, before integrate)
      applyRadial(this.L, this.params, this.fx, this.fy);   // halo pull (after target, before collision)
      applyCollision(this.L, this.params, this.fx, this.fy);
      integrate(this.L, this.params, this.fx, this.fy, this.alphaVal);
    }
  }

  // Live tune — the step loop reads this.params (incl. theta) every step, so a partial
  // mutation is live next step. Object.assign leaves omitted fields intact. A change
  // re-warms alpha to full (d3's alpha(1).restart) so the layout re-settles.
  setParams(partial: Partial<ForceParams>): void {
    Object.assign(this.params, partial);
    if (partial.alphaDecay !== undefined) this.alphaDecay = partial.alphaDecay;
    if (partial.alphaMin !== undefined) this.alphaMin = partial.alphaMin;
    if (partial.alphaTarget !== undefined) this.alphaTarget = partial.alphaTarget;
    this.reheatAlpha();
  }

  private reheatAlpha(): void { this.alphaVal = ALPHA_DEFAULT; this.settled = false; }

  get alpha(): number { return this.alphaVal; }
  get isSettled(): boolean { return this.settled; }

  positions(): Float32Array {
    const { count, x, y } = this.L;
    const out = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) { out[2 * i] = x[i]; out[2 * i + 1] = y[i]; }
    return out;
  }

  pin(index: number, x: number, y: number): void {
    this.L.fixed[index] = 1;
    this.L.x[index] = x; this.L.y[index] = y;
    this.L.vx[index] = 0; this.L.vy[index] = 0;
    this.reheatAlpha();   // a drag/pin reheats so the layout re-settles around it
  }

  unpin(index: number): void { this.L.fixed[index] = 0; this.reheatAlpha(); }

  dispose(): void { /* SoA + tree pools GC with the kernel — no external handles */ }

  get count(): number { return this.L.count; }
  get indexOf(): (id: string) => number { return this.L.index.indexOf; }
}
