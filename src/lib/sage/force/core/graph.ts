// Vendored from unstoppable@996723a — packages/force/src/core/graph.ts — verbatim
import type { GraphInput } from "./types";

export interface GraphIndex {
  count: number;
  ids: string[];                    // dense index → id (canonical sorted order)
  indexOf: (id: string) => number;  // id → dense index, -1 if unknown
}

// Canonical ordering: sort ids (string compare) so input array order never
// affects the layout. Duplicate ids collapse to a single node.
export function buildIndex(input: GraphInput): GraphIndex {
  const ids = Array.from(new Set(input.nodes.map((n) => n.id))).sort();
  const map = new Map<string, number>();
  for (let i = 0; i < ids.length; i++) map.set(ids[i], i);
  return { count: ids.length, ids, indexOf: (id) => map.get(id) ?? -1 };
}

export interface CSR {
  offsets: Uint32Array;   // length count+1
  targets: Uint32Array;   // length 2*E
  weights: Float32Array;  // length 2*E, parallel to targets
  degree: Uint32Array;    // length count
  edgeCount: number;      // E (undirected, deduped, self-loops dropped)
}

// Undirected CSR adjacency. Each edge contributes both directions. Self-loops
// dropped; parallel edges (same unordered pair) collapse with summed weight.
// Edges are sorted canonically before fill so neighbour-list order — and thus
// the float-accumulation order in forces.ts — is input-order-independent.
export function buildCSR(input: GraphInput, index: GraphIndex): CSR {
  const n = index.count;
  const pairs = new Map<number, number>();          // key lo*n+hi (lo<hi) → weight
  for (const e of input.edges) {
    const a = index.indexOf(e.source);
    const b = index.indexOf(e.target);
    if (a < 0 || b < 0 || a === b) continue;         // drop unknown & self-loops
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const key = lo * n + hi;
    pairs.set(key, (pairs.get(key) ?? 0) + (e.weight ?? 1));
  }

  const edges: Array<[number, number, number]> = [];
  for (const [key, w] of pairs) edges.push([Math.floor(key / n), key % n, w]);
  edges.sort((p, q) => (p[0] - q[0]) || (p[1] - q[1]));

  const degree = new Uint32Array(n);
  for (const [a, b] of edges) { degree[a]++; degree[b]++; }

  const offsets = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) offsets[i + 1] = offsets[i] + degree[i];

  const total = offsets[n];                          // = 2*E
  const targets = new Uint32Array(total);
  const weights = new Float32Array(total);
  const cursor = offsets.slice(0, n);                // per-node write cursor
  for (const [a, b, w] of edges) {
    targets[cursor[a]] = b; weights[cursor[a]] = w; cursor[a]++;
    targets[cursor[b]] = a; weights[cursor[b]] = w; cursor[b]++;
  }

  return { offsets, targets, weights, degree, edgeCount: edges.length };
}
