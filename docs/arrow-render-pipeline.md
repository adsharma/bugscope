# Arrow → Render Pipeline (large-graph loading)

Status: increment 1 landed. This doc is the design record for the zero-copy
Arrow transport between liblbug/icebug and the renderer, and the roadmap to the
billion-edge goal: open a large graph fast, show top-PageRank nodes + top
clusters first, bounded RAM, then explore incrementally.

## Why JSON IPC had to go

`GraphData` crosses Tauri IPC through serde JSON — including `csrArrowIpc`
(`Vec<u8>`), which serialized as a JSON array of numbers (~6–20× byte
inflation) that the WebView then parsed element-by-element. Fine at 15k nodes;
fatal at millions of edges.

## Landed (increment 1)

| Piece | Where |
|---|---|
| Raw-binary IPC channel | `get_graph_link_indices` command → `tauri::ipc::Response` (`src-tauri/src/lib.rs`) |
| Bulk column serializer | `link_indices_to_arrow_ipc` — one Arrow IPC stream: `source_idx: u32`, `target_idx: u32` per link |
| Deterministic index space | `sort_nodes_by_id` — JSON `nodes[]` and binary indices are built in independent DB reads; sorted-by-id order makes them agree without shipping strings twice |
| Precomputed PageRank attach | `read_pagerank_scores` reads an optional `pagerank` node table from the .lbdb; scores ride the existing JSON as `node.pageRank` (nodes are the small side in a summary view) |
| Zero-copy JS decode | `src/graph/graphIpc.ts` — `tableFromIPC` + `getChild(...).toArray()` returns typed-array *views* over Arrow buffers: no per-element loop, no copy. `pageRankVector` aligns scores into a `Float32Array` with NaN for unranked nodes |
| Binary invoke helper | `src/services/ipc.ts` `invokeBinaryCommand` |

Contract: link index i connects `nodes[sourceIdx[i]]` → `nodes[targetIdx[i]]`.
Memory cost per edge on the JS side: 8 bytes + one stream header. Strings exist
once, in the JSON payload, only for rendered nodes.

## Roadmap

### Increment 2 — summary-first loading (the billion-edge entry point)

Never run `MATCH (a)-[r]->(b) RETURN a,r,b LIMIT N` against a billion-edge DB.
Instead, precompute offline (write back into the .lbdb or a sidecar file):

- `pagerank(node_id u64, score f32)` — already consumed by increment 1.
- Cluster membership at 2–3 granularities (Leiden levels), as `(node_id,
  cluster_id)` tables.

New command `get_graph_summary(id, k)`:
1. Top-K by PageRank (K ≈ 2–10k) via `SELECT ... ORDER BY score DESC LIMIT k`
   — index-backed, O(K log N).
2. Top clusters by size/aggregate PageRank; cluster "supernodes" with
   `hiddenCount` reuse the existing expander machinery.
3. Edges restricted to the visible set, streamed as additional Arrow batches
   (`source_idx`/`target_idx` computed against the same sorted node order).

The current `seed_graph_from_full` degree-ranking becomes the fallback path
only when no pagerank table exists.

### Increment 3 — chunked streaming

Switch the summary response to an Arrow IPC *stream* of multiple record
batches written progressively; Tauri raw channel delivers chunks; the decoder
already tolerates multi-batch streams (`tableFromIPC` concatenates). First
paint after batch 0, not after the full payload.

### Increment 4 — GL pool adoption

`displayPipeline.fillFrame` currently copies from per-node attrs each frame.
Give it the decoded columns directly: positions come from the layout worker as
transferable ArrayBuffers, static attributes (cluster color class, base size)
live in the Arrow views, and the frame loop writes only dirty ranges. End state:
DB Arrow result → IPC bytes → GL buffer with exactly two memcpys total.

### Increment 5 — incremental exploration

Expansion queries (`expand_node`, neighborhood) return *deltas* as small Arrow
batches: new node rows + new link rows + updated counts. The store appends into
grow-only pools (the field-layer convention already in place); the renderer's
instance counts bump; no rebuild of existing buffers.

## Non-goals / notes

- The old `IcebugSigmaGraph` built two Arrow tables nothing read; deleted in
  the sigma-ectomy. Here every column has a named consumer.
- `apache-arrow` JS was already a dependency (CSR decode); no new deps.
- Rust tests: `link_indices_ipc_roundtrips_to_typed_arrays`,
  `sort_nodes_by_id_gives_deterministic_index_space`. TS tests:
  `src/graph/graphIpc.test.ts`. Run Rust tests with
  `LD_LIBRARY_PATH=liblbug cargo test --no-default-features`.
