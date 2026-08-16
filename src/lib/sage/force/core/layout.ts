// Vendored from unstoppable@996723a — packages/force/src/core/layout.ts — verbatim
import type { GraphInput, LayoutBuffers } from "./types";
import { buildIndex, buildCSR, type GraphIndex } from "./graph";

export interface Layout extends LayoutBuffers {
  index: GraphIndex;
  buffer: ArrayBuffer;   // the single backing allocation (Wasm maps this directly)
}

// One ArrayBuffer, sub-viewed as SoA — a single allocation, cache-friendly, and
// the exact memory a Wasm backend would map. All 4-byte views (Float32/Uint32)
// pack first so every offset stays word-aligned; the Uint8 `fixed` view trails.
export function allocLayout(input: GraphInput): Layout {
  const index = buildIndex(input);
  const csr = buildCSR(input, index);
  const n = index.count;
  const e2 = csr.targets.length;             // 2*E

  const words =
    5 * n +          // x y vx vy mass
    (n + 1) +        // csrOffsets
    e2 +             // csrTargets
    e2;              // csrWeights
  const buffer = new ArrayBuffer(words * 4 + n);   // + n bytes for `fixed`

  let off = 0;
  const f32 = (len: number) => { const v = new Float32Array(buffer, off, len); off += len * 4; return v; };
  const u32 = (len: number) => { const v = new Uint32Array(buffer, off, len); off += len * 4; return v; };
  const x = f32(n), y = f32(n), vx = f32(n), vy = f32(n), mass = f32(n);
  const csrOffsets = u32(n + 1);
  const csrTargets = u32(e2);
  const csrWeights = f32(e2);
  const fixed = new Uint8Array(buffer, off, n);

  csrOffsets.set(csr.offsets);
  csrTargets.set(csr.targets);
  csrWeights.set(csr.weights);
  for (let i = 0; i < n; i++) mass[i] = 1 + csr.degree[i];   // d3 convention

  return { count: n, x, y, vx, vy, mass, fixed, csrOffsets, csrTargets, csrWeights, index, buffer };
}
