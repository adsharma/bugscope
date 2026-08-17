// Vendored from unstoppable@ec3ef40 — packages/force/src/backends/wasm/worker.ts — deviation:
// the import specifier `@sage/force-wasm` is rewritten to the relative `../../../force-wasm`
// (see driver.ts). Nothing else changed — Vite bundles this file as a module-worker entry via
// the `new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })` in index.ts.
/// <reference lib="webworker" />
import { initForceWasm, type ForceWasmExports } from "../../../force-wasm";
import {
  stageAndInit,
  stageAndSeed,
  readPositions,
  stageAndInitFixed,
  readPositionsFixedF32,
  readPositionsFixed,
  type StageArrays,
} from "./driver";
import type { ForceParams } from "../../core/types";

// The off-main-thread solver. Owns ALL wasm state; the main thread never touches
// linear memory. Exchange is postMessage + transferable ArrayBuffers only — NO
// SharedArrayBuffer, so no COOP/COEP headers are required.

type InitMsg = {
  cmd: "init";
  id: number;
  count: number;
  edgeSlots: number;
  params: ForceParams;
  fixedPoint?: boolean; // drive the Q16 consensus solver instead of the f32 solver
} & StageArrays;
type StepMsg = { cmd: "step"; id: number; n: number };
// pin/unpin/setAlphaTarget/seed are FIRE-AND-FORGET (no id, no reply): they mutate sim
// state that the next step's reply already reflects, and the main thread mirrors the
// alpha consequences itself (see WasmKernel). `reheat` mirrors the TS kernels' trailing
// flag; `seed` carries the whole interleaved buffer in ONE message, transferred.
type PinMsg = { cmd: "pin"; i: number; x: number; y: number; reheat?: boolean };
type UnpinMsg = { cmd: "unpin"; i: number; reheat?: boolean };
type AlphaTargetMsg = { cmd: "alphaTarget"; target: number };
type SeedMsg = { cmd: "seed"; positions: Float32Array; alpha?: number };
type Msg = InitMsg | StepMsg | PinMsg | UnpinMsg | AlphaTargetMsg | SeedMsg;

let wasm: ForceWasmExports | null = null;
let count = 0;
let useFixed = false; // set at init — selects the fgx_* entry points

// f32 positions for the renderer; when in fixed mode also the raw i64 truth (so a
// live positionsFixed() is available without re-reading wasm memory each request).
function reply(id: number) {
  const w = wasm!;
  const positions = useFixed ? readPositionsFixedF32(w, count) : readPositions(w, count);
  const transfer: Transferable[] = [positions.buffer];
  if (useFixed) {
    const positionsFixed = readPositionsFixed(w, count);
    transfer.push(positionsFixed.buffer);
    (self as unknown as Worker).postMessage({ id, positions, positionsFixed }, transfer);
    return;
  }
  (self as unknown as Worker).postMessage({ id, positions }, transfer);
}

self.onmessage = async (ev: MessageEvent<Msg>) => {
  const m = ev.data;
  switch (m.cmd) {
    case "init": {
      wasm = await initForceWasm();
      count = m.count;
      useFixed = m.fixedPoint === true;
      const arrays = {
        x: m.x, y: m.y, mass: m.mass, fixed: m.fixed,
        offsets: m.offsets, targets: m.targets, weights: m.weights,
      };
      if (useFixed) stageAndInitFixed(wasm, m.count, m.edgeSlots, arrays, m.params);
      else stageAndInit(wasm, m.count, m.edgeSlots, arrays, m.params);
      reply(m.id); // ready + initial positions
      break;
    }
    case "step": {
      if (!wasm) return;
      if (useFixed) wasm.fgx_step(m.n);
      else wasm.fg_step(m.n);
      reply(m.id);
      break;
    }
    // The `reheat` flag, alphaTarget and seed are SCALAR-ONLY seams: the Q16 consensus twin
    // keeps its original unconditional-reheat pin/unpin and has no seed entry point at all
    // (a determinism review gates mirroring them — see crates/force/src/lib.rs). So in fixed
    // mode `reheat: false` degrades to a reheat, and alphaTarget/seed are no-ops.
    case "pin":
      if (useFixed) wasm?.fgx_pin(m.i, m.x, m.y);
      else wasm?.fg_pin(m.i, m.x, m.y, m.reheat === false ? 0 : 1);
      break;
    case "unpin":
      if (useFixed) wasm?.fgx_unpin(m.i);
      else wasm?.fg_unpin(m.i, m.reheat === false ? 0 : 1);
      break;
    case "alphaTarget":
      if (!useFixed) wasm?.fg_set_alpha_target(m.target);
      break;
    case "seed":
      if (!useFixed && wasm) stageAndSeed(wasm, m.positions, m.alpha);
      break;
  }
};
