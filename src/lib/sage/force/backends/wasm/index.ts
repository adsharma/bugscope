// Vendored from unstoppable@ec3ef40 — packages/force/src/backends/wasm/index.ts — verbatim
import {
  type ForceKernel, type ForceParams, type GraphInput,
  ALPHA_DECAY_DEFAULT, ALPHA_MIN_DEFAULT, ALPHA_TARGET_DEFAULT, ALPHA_DEFAULT,
} from "../../core/types";
import { allocLayout, type Layout } from "../../core/layout";
import { initPositions } from "../../core/init";

// WasmKernel — the async ForceKernel that drives the Rust solver in a Web Worker.
// The Layout (SoA + CSR) is built on the MAIN thread via the shared core (so id→index
// and the deterministic seeded start match every other backend), then the SoA/CSR are
// transferred into the worker, which owns the wasm sim. useForce already awaits
// init/step and guards re-entry with `busy`, so this async kernel drops in unchanged.
//
// Exchange is postMessage + transferable ArrayBuffers — no SharedArrayBuffer.
type WorkerReply = { id: number; positions: Float32Array; positionsFixed?: BigInt64Array };

export class WasmKernel implements ForceKernel {
  private worker: Worker | null = null;
  private L!: Layout;
  private cache: Float32Array = new Float32Array(0); // latest interleaved positions (main-thread copy)
  private cacheFixed: BigInt64Array = new BigInt64Array(0); // raw Q16 truth (fixed mode only)
  private nextId = 1;
  private pending = new Map<number, (r: WorkerReply) => void>();
  private readonly fixedPoint: boolean;

  // CPU-side MIRROR of the wasm alpha budget. The authoritative alpha (and the actual
  // physics + parking) lives in the worker's Rust sim; this f64 mirror advances the same
  // decay formula so the main thread knows when to park the RAF (isSettled) without an
  // extra ABI round-trip. Close enough for RAF gating; the wasm's own alpha drives state.
  // Every seam that touches alpha — pin/unpin's reheat flag, setAlphaTarget, seedPositions —
  // updates BOTH sides, which is what makes `alpha`/`isSettled` a usable settle signal for a
  // frame loop that only ever sees this side of the worker boundary.
  private alphaVal = ALPHA_DEFAULT;
  private alphaDecay = ALPHA_DECAY_DEFAULT;
  private alphaMin = ALPHA_MIN_DEFAULT;
  private alphaTarget = ALPHA_TARGET_DEFAULT;
  private settled = false;

  // fixedPoint=true drives the Q16 consensus solver (fgx_*) instead of the f32 one.
  constructor(fixedPoint = false) {
    this.fixedPoint = fixedPoint;
  }

  private post(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<WorkerReply> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.worker!.postMessage({ ...msg, id }, transfer);
    });
  }

  async init(graph: GraphInput, params: ForceParams, seed: number): Promise<void> {
    // Build + seed on the main thread — identical start to the CPU backends.
    this.L = allocLayout(graph);
    this.alphaVal = params.alpha ?? ALPHA_DEFAULT;
    this.alphaDecay = params.alphaDecay ?? ALPHA_DECAY_DEFAULT;
    this.alphaMin = params.alphaMin ?? ALPHA_MIN_DEFAULT;
    this.alphaTarget = params.alphaTarget ?? ALPHA_TARGET_DEFAULT;
    this.settled = false;
    initPositions(this.L.count, seed, this.L.x, this.L.y);
    this.cache = this.interleave(); // so positions() is valid before the first step

    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (ev: MessageEvent<WorkerReply>) => {
      const cb = this.pending.get(ev.data.id);
      if (cb) {
        this.pending.delete(ev.data.id);
        cb(ev.data);
      }
    };

    // Transfer standalone copies of each array (slice() gives each its own buffer, so
    // the main-thread Layout stays intact for id→index + pin mapping). vx/vy start 0
    // in Rust, so they aren't sent.
    const x = this.L.x.slice();
    const y = this.L.y.slice();
    const mass = this.L.mass.slice();
    const fixed = this.L.fixed.slice();
    const offsets = this.L.csrOffsets.slice();
    const targets = this.L.csrTargets.slice();
    const weights = this.L.csrWeights.slice();

    const reply = await this.post(
      {
        cmd: "init",
        count: this.L.count,
        edgeSlots: targets.length,
        params,
        fixedPoint: this.fixedPoint,
        x,
        y,
        mass,
        fixed,
        offsets,
        targets,
        weights,
      },
      [x.buffer, y.buffer, mass.buffer, fixed.buffer, offsets.buffer, targets.buffer, weights.buffer],
    );
    this.absorb(reply);
  }

  async step(n = 1): Promise<void> {
    if (!this.worker) return;
    // Advance the alpha mirror the same way the worker's sim does (break BEFORE decay),
    // so isSettled flips at ~the same step the wasm sim stops moving. Sending extra
    // steps after park is harmless — the wasm loop no-ops once its own alpha < min.
    for (let s = 0; s < n; s++) {
      if (this.alphaVal < this.alphaMin) { this.settled = true; break; }
      this.alphaVal += (this.alphaTarget - this.alphaVal) * this.alphaDecay;
    }
    this.absorb(await this.post({ cmd: "step", n }));
  }

  // NOTE: setParams is intentionally NOT implemented — params live baked in the worker's
  // Rust `Sim` (set at fg_init). A live setter is deferred (needs a future `fg_set_params`
  // crate export + a `{cmd:'setParams'}` worker message); until then useForce reheats.



  private absorb(r: WorkerReply): void {
    this.cache = r.positions;
    if (r.positionsFixed) this.cacheFixed = r.positionsFixed;
  }

  positions(): Float32Array {
    return this.cache;
  }

  // The raw Q16 i64 truth (fixed mode only; empty otherwise).
  positionsFixed(): BigInt64Array {
    return this.cacheFixed;
  }

  // `reheat` defaults to true — the historical unconditional reheat — so only a caller that
  // asks for it sees a difference: a drag re-pinning the SAME node every frame, which is a
  // position update, not a new perturbation. The flag crosses the ABI as a u32 on the wasm
  // side; here it also decides whether the CPU alpha mirror re-warms, which is what keeps
  // isSettled (and therefore the RAF) honest without an extra round-trip.
  pin(index: number, x: number, y: number, reheat = true): void {
    this.worker?.postMessage({ cmd: "pin", i: index, x, y, reheat });
    if (reheat) this.reheatAlpha();   // mirror the worker's pin reheat so the RAF resumes
  }

  unpin(index: number, reheat = true): void {
    this.worker?.postMessage({ cmd: "unpin", i: index, reheat });
    if (reheat) this.reheatAlpha();
  }

  // Non-reheating alpha target, mirrored on both sides of the boundary: the worker's Sim
  // cools toward it, and the CPU mirror does the same so isSettled still predicts the park.
  setAlphaTarget(target: number): void {
    this.alphaTarget = target;
    this.worker?.postMessage({ cmd: "alphaTarget", target });
  }

  // Bulk warm seed across the worker boundary in ONE message. The buffer is COPIED before it
  // is transferred — transfer detaches, and detaching the caller's array to seed a sim would
  // be a nasty surprise in an API whose whole job is "here is a layout I already have". The
  // main-thread mirrors (Layout SoA + the positions() cache) are written synchronously so
  // positions() is correct immediately, before the next step's reply lands.
  seedPositions(positions: Float32Array, opts?: { alpha?: number }): void {
    const { count, x, y, vx, vy } = this.L;
    const n = Math.min(count, positions.length >> 1);
    for (let i = 0; i < n; i++) { x[i] = positions[2 * i]; y[i] = positions[2 * i + 1]; }
    vx.fill(0); vy.fill(0);
    this.cache = this.interleave();
    const a = opts?.alpha;
    if (a !== undefined) { this.alphaVal = a; this.settled = a < this.alphaMin; }
    const copy = positions.slice();
    this.worker?.postMessage({ cmd: "seed", positions: copy, alpha: a }, [copy.buffer]);
  }

  private reheatAlpha(): void { this.alphaVal = ALPHA_DEFAULT; this.settled = false; }

  get alpha(): number { return this.alphaVal; }
  get isSettled(): boolean { return this.settled; }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }

  get count(): number {
    return this.L.count;
  }

  get indexOf(): (id: string) => number {
    return this.L.index.indexOf;
  }

  private interleave(): Float32Array {
    const { count, x, y } = this.L;
    const out = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      out[2 * i] = x[i];
      out[2 * i + 1] = y[i];
    }
    return out;
  }
}
