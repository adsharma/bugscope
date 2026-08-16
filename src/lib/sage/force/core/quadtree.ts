// Vendored from unstoppable@996723a — packages/force/src/core/quadtree.ts — verbatim
import type { ForceParams } from "./types";
import type { Layout } from "./layout";

// Array-backed Barnes-Hut quadtree — the O(N log N) charge approximation that
// stands in for forces.ts `applyCharge`'s O(N²) sum. NO per-node object alloc:
// cells live in parallel typed-array pools indexed by integer, grown by doubling
// and reused across steps. Same F = charge·mass_i·mass_j / r² and EPS clamp as
// forces.ts; a cell far enough (width/dist < theta) collapses to one body at its
// center-of-mass. Everything here is bit-stable: fixed child ordering (quadrant
// 0..3), body iteration in dense 0..count-1 order, no Map/object-identity walks.

const EPS = 1e-6;           // matches forces.ts — kills the r→0 singularity
const EPS2 = EPS * EPS;
const HALF_FLOOR = 1e-6;    // stop subdividing below this half-width: coincident /
                            // near-coincident points chain in a leaf (bounds depth)

// cell kind
const EMPTY = 0, LEAF = 1, INTERNAL = 2;

export class QuadTree {
  // cell pools (index 0 = root), grown on demand
  private cap = 0;
  private kind = new Uint8Array(0);
  private body = new Int32Array(0);        // leaf: head of coincident chain, else -1
  private child = new Int32Array(0);       // 4 per cell: children[cell*4 + q], -1 empty
  private cmass = new Float64Array(0);      // aggregate mass (f64 for a tighter COM)
  private wmass = new Float64Array(0);      // charge-WEIGHTED mass Σ chargeMul[b]·mass[b] (force magnitude;
                                            //   ≡ cmass when chargeMul absent/≡1). COM stays mass-weighted.
  private comX = new Float64Array(0);
  private comY = new Float64Array(0);
  private cellCount = 0;

  // per-body coincident-chain links, sized to Layout.count
  private next = new Int32Array(0);

  // root square bounds (all cells derive their bounds by halving, carried top-down)
  private rootCx = 0; private rootCy = 0; private rootHalf = 1;

  // walk stack (cell + its half-width), grown on demand
  private stCell = new Int32Array(64);
  private stHalf = new Float64Array(64);

  private growCells(need: number): void {
    if (need <= this.cap) return;
    let c = this.cap === 0 ? 1 : this.cap;
    while (c < need) c *= 2;
    const kind = new Uint8Array(c);       kind.set(this.kind);
    const body = new Int32Array(c);       body.set(this.body);
    const child = new Int32Array(c * 4);  child.set(this.child);
    const cmass = new Float64Array(c);    cmass.set(this.cmass);
    const wmass = new Float64Array(c);    wmass.set(this.wmass);
    const comX = new Float64Array(c);     comX.set(this.comX);
    const comY = new Float64Array(c);     comY.set(this.comY);
    this.kind = kind; this.body = body; this.child = child;
    this.cmass = cmass; this.wmass = wmass; this.comX = comX; this.comY = comY;
    this.cap = c;
  }

  private newCell(): number {
    const i = this.cellCount++;
    if (i >= this.cap) this.growCells(i + 1);
    this.kind[i] = EMPTY; this.body[i] = -1;
    const b = i * 4;
    this.child[b] = -1; this.child[b + 1] = -1; this.child[b + 2] = -1; this.child[b + 3] = -1;
    return i;
  }

  // quadrant of (px,py) about a cell centre — fixed ordering: +x adds 1, +y adds 2
  private quadrant(cx: number, cy: number, px: number, py: number): number {
    return (px >= cx ? 1 : 0) + (py >= cy ? 2 : 0);
  }

  // Rebuild the tree from the current Layout positions. Reuses pools; grows if the
  // graph is bigger than any seen so far. After this, COM/mass are filled for every
  // live cell (children always allocate after their parent, so a single reverse-
  // index sweep is a valid post-order).
  build(L: Layout, cmul?: Float32Array): void {
    const { count, x, y, mass } = L;
    this.cellCount = 0;
    if (this.next.length < count) this.next = new Int32Array(count);

    // bounding square, centred, half = max half-extent (+ pad so no point sits on
    // the outer edge). Degenerate (0 or 1 pt / all coincident) → half floor of 1.
    if (count === 0) return;
    let minX = x[0], maxX = x[0], minY = y[0], maxY = y[0];
    for (let i = 1; i < count; i++) {
      if (x[i] < minX) minX = x[i]; else if (x[i] > maxX) maxX = x[i];
      if (y[i] < minY) minY = y[i]; else if (y[i] > maxY) maxY = y[i];
    }
    this.rootCx = (minX + maxX) / 2;
    this.rootCy = (minY + maxY) / 2;
    let half = Math.max(maxX - minX, maxY - minY) / 2;
    if (!(half > HALF_FLOOR)) half = 1;
    this.rootHalf = half * 1.0000001;   // pad the boundary

    this.newCell();   // root = cell 0

    for (let b = 0; b < count; b++) this.insert(b, x, y);
    this.computeMass(x, y, mass, cmul);
  }

  private insert(b: number, x: Float32Array, y: Float32Array): void {
    let cell = 0;
    let cx = this.rootCx, cy = this.rootCy, half = this.rootHalf;
    const bx = x[b], by = y[b];
    for (;;) {
      const k = this.kind[cell];
      if (k === EMPTY) {
        this.kind[cell] = LEAF; this.body[cell] = b; this.next[b] = -1;
        return;
      }
      if (k === LEAF) {
        const p = this.body[cell];
        // exact coincidence, or we've subdivided as far as we allow → chain in leaf
        if ((x[p] === bx && y[p] === by) || half <= HALF_FLOOR) {
          this.next[b] = this.body[cell]; this.body[cell] = b;   // prepend
          return;
        }
        // subdivide: this cell becomes internal, existing chain drops to one child
        this.kind[cell] = INTERNAL; this.body[cell] = -1;
        const qp = this.quadrant(cx, cy, x[p], y[p]);
        const cp = this.newCell();
        this.kind[cp] = LEAF; this.body[cp] = p;   // chain's `next` links stay intact
        this.child[cell * 4 + qp] = cp;
        // fall through: re-enter this now-internal cell to place b
        continue;
      }
      // INTERNAL — descend into b's quadrant, subdividing bounds as we go
      const q = this.quadrant(cx, cy, bx, by);
      const slot = cell * 4 + q;
      const ch = this.child[slot];
      const nHalf = half / 2;
      if (ch === -1) {
        const nc = this.newCell();
        this.kind[nc] = LEAF; this.body[nc] = b; this.next[b] = -1;
        this.child[slot] = nc;
        return;
      }
      cx += (q & 1) ? nHalf : -nHalf;
      cy += (q & 2) ? nHalf : -nHalf;
      half = nHalf;
      cell = ch;
    }
  }

  // Bottom-up COM. Child cells always have a higher index than their parent, so a
  // single high→low sweep computes children before parents (a valid post-order).
  private computeMass(x: Float32Array, y: Float32Array, mass: Float32Array, cmul?: Float32Array): void {
    const { kind, body, child, cmass, wmass, comX, comY, next } = this;
    for (let c = this.cellCount - 1; c >= 0; c--) {
      const k = kind[c];
      if (k === LEAF) {
        let m = 0, wm = 0, wx = 0, wy = 0;
        for (let b = body[c]; b !== -1; b = next[b]) {
          const mb = mass[b];
          m += mb; wm += cmul ? cmul[b] * mb : mb;   // charge-weighted (cmul≡1 ⇒ wm === m, exact)
          wx += mb * x[b]; wy += mb * y[b];           // COM stays mass-weighted, not charge-weighted
        }
        cmass[c] = m; wmass[c] = wm; comX[c] = wx / m; comY[c] = wy / m;
      } else if (k === INTERNAL) {
        let m = 0, wm = 0, wx = 0, wy = 0;
        const base = c * 4;
        for (let q = 0; q < 4; q++) {
          const ch = child[base + q];
          if (ch === -1) continue;
          const mc = cmass[ch];
          m += mc; wm += wmass[ch]; wx += mc * comX[ch]; wy += mc * comY[ch];
        }
        cmass[c] = m; wmass[c] = wm; comX[c] = wx / m; comY[c] = wy / m;
      } else {
        cmass[c] = 0; wmass[c] = 0;   // empty root (count===0 handled earlier; kept for safety)
      }
    }
  }

  // Accumulate the Barnes-Hut charge force into fx/fy for every body. Same sum as
  // forces.ts `applyCharge` but grouping far cells: accept a cell as a single body
  // when width/dist < theta (⇔ width² < theta²·r²), else open it. A cell that
  // contains body i is always close (dist ≤ cell diagonal) so it is always opened —
  // i's own contribution is excluded exactly at the leaf.
  accumulateCharge(L: Layout, p: ForceParams, fx: Float32Array, fy: Float32Array): void {
    const { count, x, y, mass } = L;
    if (count === 0) return;
    const theta = p.theta ?? 0.9;
    const theta2 = theta * theta;
    const charge = p.charge;
    const cmul = p.chargeMul;   // per-node source multiplier (folded into wmass / the leaf term)
    const { kind, body, child, wmass, comX, comY, next } = this;

    for (let i = 0; i < count; i++) {
      const xi = x[i], yi = y[i], mi = mass[i];
      let ax = 0, ay = 0;
      let top = 0;
      this.stCell[0] = 0; this.stHalf[0] = this.rootHalf; top = 1;
      while (top > 0) {
        top--;
        const cell = this.stCell[top];
        const half = this.stHalf[top];
        const k = kind[cell];
        if (k === EMPTY) continue;
        if (k === INTERNAL) {
          const dx = comX[cell] - xi, dy = comY[cell] - yi;
          let r2 = dx * dx + dy * dy;
          if (r2 < EPS2) r2 = EPS2;
          const width = half + half;
          if (width * width < theta2 * r2) {
            const w = charge * mi * wmass[cell] / r2;   // signed, per-displacement (charge-weighted mass)
            ax += dx * w; ay += dy * w;
          } else {
            const nHalf = half / 2;
            const base = cell * 4;
            if (top + 4 > this.stCell.length) this.growStack();
            for (let q = 0; q < 4; q++) {
              const ch = child[base + q];
              if (ch === -1) continue;
              this.stCell[top] = ch; this.stHalf[top] = nHalf; top++;
            }
          }
        } else {   // LEAF — exact pairwise over the chain, skipping self
          for (let b = body[cell]; b !== -1; b = next[b]) {
            if (b === i) continue;
            const dx = x[b] - xi, dy = y[b] - yi;
            let r2 = dx * dx + dy * dy;
            if (r2 < EPS2) r2 = EPS2;
            const mb = cmul ? cmul[b] * mass[b] : mass[b];   // source-weighted (cmul≡1 ⇒ === mass[b])
            const w = charge * mi * mb / r2;
            ax += dx * w; ay += dy * w;
          }
        }
      }
      fx[i] += ax; fy[i] += ay;
    }
  }

  private growStack(): void {
    const n = this.stCell.length * 2;
    const c = new Int32Array(n); c.set(this.stCell);
    const h = new Float64Array(n); h.set(this.stHalf);
    this.stCell = c; this.stHalf = h;
  }
}

// Convenience free function matching the spec signature: build a throwaway tree
// from L and accumulate. The kernel holds a persistent QuadTree instead (see
// barnesHut.ts) so pools survive across steps — this is for tests / one-shots.
export function accumulateCharge(
  L: Layout, p: ForceParams, fx: Float32Array, fy: Float32Array,
): void {
  const t = new QuadTree();
  t.build(L, p.chargeMul);
  t.accumulateCharge(L, p, fx, fy);
}
