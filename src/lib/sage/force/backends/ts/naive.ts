// Vendored from unstoppable@996723a — packages/force/src/backends/ts/naive.ts — verbatim
import type { ForceKernel } from "../../core/types";
import { ReferenceKernel } from "../../core/forces";

// The naive O(N²) backend IS the oracle: identical charge/link/center/collision/
// integrate path. Kept as its own named backend so the registry can select it as
// the zero-dependency production fallback for small N (and the correctness anchor
// every other backend is diffed against). No behaviour of its own to add.
export class NaiveKernel extends ReferenceKernel implements ForceKernel {}
