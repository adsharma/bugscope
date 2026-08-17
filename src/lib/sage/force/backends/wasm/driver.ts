// Vendored from unstoppable@ec3ef40 — packages/force/src/backends/wasm/driver.ts — deviation:
// the import specifier `@sage/force-wasm` (a workspace package in unstoppable) is rewritten to the
// relative path of the vendored copy, `../../../force-wasm`. Nothing else changed.
import type { ForceWasmExports } from "../../../force-wasm";
import {
  type ForceParams,
  ALPHA_DECAY_DEFAULT, ALPHA_MIN_DEFAULT, ALPHA_TARGET_DEFAULT, ALPHA_DEFAULT,
} from "../../core/types";

// Pure staging helpers shared by the Worker and the headless parity test — the only
// code that touches the wasm numeric ABI. Keeping it here (not in the worker) is what
// lets the Node test drive the exact same init/step path without a browser.

// IMPORTANT: any wasm call that can grow linear memory (alloc, fg_init, fg_step —
// the allocator/tree pools) detaches every existing Float32Array view over
// memory.buffer. So we always create views AFTER the last growth and never hold one
// across a wasm call. `alloc(0)` is avoided (min 8 bytes) so pointers stay valid.

export interface StageArrays {
  x: Float32Array;
  y: Float32Array;
  mass: Float32Array;
  fixed: Uint8Array;
  offsets: Uint32Array; // len count+1
  targets: Uint32Array; // len 2*E
  weights: Float32Array; // len 2*E
}

const clampBytes = (n: number) => Math.max(n, 8);

// Stage the SoA + CSR into wasm memory and call fg_init. Frees the staging buffers
// after init (the Sim keeps its own owned copies). count/edgeSlots are lengths.
export function stageAndInit(
  w: ForceWasmExports,
  count: number,
  edgeSlots: number,
  a: StageArrays,
  p: ForceParams,
): void {
  // Morph well: ALWAYS a 2*count f32 target buffer (zeros when no forceTarget — the sim's
  // well is inert at strength 0, so this avoids a null-pointer ABI branch). Built here on
  // the JS heap; staged into wasm memory below with the rest.
  const gbuf = buildTargetBuf(count, p);
  const cbuf = buildChargeMulBuf(count, p);

  // Phase 1 — reserve all buffers up front (memory may grow here; no views yet). The
  // target + chargeMul buffers are alloc'd alongside the others so growth can't detach a view.
  const xB = clampBytes(a.x.byteLength);
  const yB = clampBytes(a.y.byteLength);
  const mB = clampBytes(a.mass.byteLength);
  const fB = clampBytes(a.fixed.byteLength);
  const oB = clampBytes(a.offsets.byteLength);
  const tB = clampBytes(a.targets.byteLength);
  const wB = clampBytes(a.weights.byteLength);
  const gB = clampBytes(gbuf.byteLength);
  const cB = clampBytes(cbuf.byteLength);

  const xP = w.alloc(xB);
  const yP = w.alloc(yB);
  const mP = w.alloc(mB);
  const fP = w.alloc(fB);
  const oP = w.alloc(oB);
  const tP = w.alloc(tB);
  const wP = w.alloc(wB);
  const gP = w.alloc(gB);
  const cP = w.alloc(cB);

  // Phase 2 — memory settled; write views (valid until the next growth).
  const buf = w.memory.buffer;
  new Float32Array(buf, xP, a.x.length).set(a.x);
  new Float32Array(buf, yP, a.y.length).set(a.y);
  new Float32Array(buf, mP, a.mass.length).set(a.mass);
  new Uint8Array(buf, fP, a.fixed.length).set(a.fixed);
  new Uint32Array(buf, oP, a.offsets.length).set(a.offsets);
  if (a.targets.length) new Uint32Array(buf, tP, a.targets.length).set(a.targets);
  if (a.weights.length) new Float32Array(buf, wP, a.weights.length).set(a.weights);
  if (gbuf.length) new Float32Array(buf, gP, gbuf.length).set(gbuf);
  if (cbuf.length) new Float32Array(buf, cP, cbuf.length).set(cbuf);

  w.fg_init(
    count,
    edgeSlots,
    xP,
    yP,
    mP,
    fP,
    oP,
    tP,
    wP,
    p.charge,
    p.linkDistance,
    p.linkStrength,
    p.center[0],
    p.center[1],
    p.centerStrength,
    p.velocityDecay,
    p.dt,
    p.theta ?? 0.9,
    p.alpha ?? ALPHA_DEFAULT,
    p.alphaDecay ?? ALPHA_DECAY_DEFAULT,
    p.alphaMin ?? ALPHA_MIN_DEFAULT,
    p.alphaTarget ?? ALPHA_TARGET_DEFAULT,
    gP,
    p.forceTarget?.strength ?? 0,
    cP,
  );

  // Sim copied everything into owned Vecs — release the staging buffers.
  w.dealloc(xP, xB);
  w.dealloc(yP, yB);
  w.dealloc(mP, mB);
  w.dealloc(fP, fB);
  w.dealloc(oP, oB);
  w.dealloc(tP, tB);
  w.dealloc(wP, wB);
  w.dealloc(gP, gB);
  w.dealloc(cP, cB);
}

// Build the 2*count f32 morph-well target buffer: the caller's forceTarget.positions
// clamped/zero-padded to exactly 2*count (dense-index order). Zeros when absent — the
// well is inert at strength 0, so the sim reads a valid (harmless) buffer either way.
function buildTargetBuf(count: number, p: ForceParams): Float32Array {
  const out = new Float32Array(count * 2);
  const src = p.forceTarget?.positions;
  if (src) out.set(src.subarray(0, out.length));
  return out;
}

// Build the count-length f32 per-node repulsion multiplier: p.chargeMul (dense-index order),
// DEFAULT 1.0 for absent entries / an absent array. 1.0 is exact (1·mass === mass in both f32 and
// Q16), so a graph with no chargeMul stages an all-1.0 buffer and stays byte-identical to the
// pre-gravity path — no null-pointer ABI branch, same shape as buildTargetBuf.
function buildChargeMulBuf(count: number, p: ForceParams): Float32Array {
  const out = new Float32Array(count).fill(1);
  const src = p.chargeMul;
  if (src) out.set(src.subarray(0, count));
  return out;
}

// Bulk warm seed — the staging half of ForceKernel.seedPositions. The interleaved
// [x0,y0,...] buffer is the ONLY thing that crosses: alloc (memory may grow), then a
// view (valid because nothing grows between here and the call), then fg_seed_positions,
// then release — the Sim copied the floats into its own x/y. The optional alpha rides
// a flag + value pair across the numeric ABI because every f32 — 0 included — is a
// legitimate alpha to seed at, so there is no spare sentinel.
export function stageAndSeed(w: ForceWasmExports, positions: Float32Array, alpha?: number): void {
  const bytes = clampBytes(positions.byteLength);
  const ptr = w.alloc(bytes);
  if (positions.length) new Float32Array(w.memory.buffer, ptr, positions.length).set(positions);
  w.fg_seed_positions(ptr, positions.length, alpha === undefined ? 0 : 1, alpha ?? 0);
  w.dealloc(ptr, bytes);
}

// Read the interleaved [x0,y0,...] buffer into a fresh Float32Array (copied out, so
// it survives later memory growth and is safe to transfer).
export function readPositions(w: ForceWasmExports, count: number): Float32Array {
  const ptr = w.fg_positions_ptr();
  return new Float32Array(w.memory.buffer, ptr, count * 2).slice();
}

// ── fixed-point twin ──────────────────────────────────────────────────────────
// Identical staging path to stageAndInit, but drives the Q16 entry point fgx_init.
// The SAME f32 SoA/CSR/params are staged; wasm converts them to Q16 internally.
export function stageAndInitFixed(
  w: ForceWasmExports,
  count: number,
  edgeSlots: number,
  a: StageArrays,
  p: ForceParams,
): void {
  const gbuf = buildTargetBuf(count, p);
  const cbuf = buildChargeMulBuf(count, p);

  const xB = clampBytes(a.x.byteLength);
  const yB = clampBytes(a.y.byteLength);
  const mB = clampBytes(a.mass.byteLength);
  const fB = clampBytes(a.fixed.byteLength);
  const oB = clampBytes(a.offsets.byteLength);
  const tB = clampBytes(a.targets.byteLength);
  const wB = clampBytes(a.weights.byteLength);
  const gB = clampBytes(gbuf.byteLength);
  const cB = clampBytes(cbuf.byteLength);

  const xP = w.alloc(xB);
  const yP = w.alloc(yB);
  const mP = w.alloc(mB);
  const fP = w.alloc(fB);
  const oP = w.alloc(oB);
  const tP = w.alloc(tB);
  const wP = w.alloc(wB);
  const gP = w.alloc(gB);
  const cP = w.alloc(cB);

  const buf = w.memory.buffer;
  new Float32Array(buf, xP, a.x.length).set(a.x);
  new Float32Array(buf, yP, a.y.length).set(a.y);
  new Float32Array(buf, mP, a.mass.length).set(a.mass);
  new Uint8Array(buf, fP, a.fixed.length).set(a.fixed);
  new Uint32Array(buf, oP, a.offsets.length).set(a.offsets);
  if (a.targets.length) new Uint32Array(buf, tP, a.targets.length).set(a.targets);
  if (a.weights.length) new Float32Array(buf, wP, a.weights.length).set(a.weights);
  if (gbuf.length) new Float32Array(buf, gP, gbuf.length).set(gbuf);
  if (cbuf.length) new Float32Array(buf, cP, cbuf.length).set(cbuf);

  w.fgx_init(
    count, edgeSlots, xP, yP, mP, fP, oP, tP, wP,
    p.charge, p.linkDistance, p.linkStrength, p.center[0], p.center[1],
    p.centerStrength, p.velocityDecay, p.dt, p.theta ?? 0.9,
    p.alpha ?? ALPHA_DEFAULT, p.alphaDecay ?? ALPHA_DECAY_DEFAULT,
    p.alphaMin ?? ALPHA_MIN_DEFAULT, p.alphaTarget ?? ALPHA_TARGET_DEFAULT,
    gP, p.forceTarget?.strength ?? 0, cP,
  );

  w.dealloc(xP, xB);
  w.dealloc(yP, yB);
  w.dealloc(mP, mB);
  w.dealloc(fP, fB);
  w.dealloc(oP, oB);
  w.dealloc(tP, tB);
  w.dealloc(wP, wB);
  w.dealloc(gP, gB);
  w.dealloc(cP, cB);
}

// Q16→f32 interleaved positions (for the renderer), copied out.
export function readPositionsFixedF32(w: ForceWasmExports, count: number): Float32Array {
  const ptr = w.fgx_positions_ptr();
  return new Float32Array(w.memory.buffer, ptr, count * 2).slice();
}

// The raw i64 (Q16) interleaved positions — the integer truth, copied out.
export function readPositionsFixed(w: ForceWasmExports, count: number): BigInt64Array {
  const ptr = w.fgx_positions_fixed_ptr();
  return new BigInt64Array(w.memory.buffer, ptr, count * 2).slice();
}
