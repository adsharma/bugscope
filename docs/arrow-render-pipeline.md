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

### Increment 2 — summary-first loading (LANDED)

Never run `MATCH (a)-[r]->(b) RETURN a,r,b LIMIT N` against a billion-edge DB.
`get_graph` now builds a **PageRank summary** when a sidecar database exists:

- Sidecar discovery: `<dir>/page_rank.lbdb`, then `<dir>/<stem>/page_rank.lbdb`
  (`find_pagerank_db`). Missing/unreadable sidecar → existing scan fallback.
- Top-K by rank (`ORDER BY rank ASC LIMIT k` — served from column statistics,
  sub-second on 91.6M rows). K = `SUMMARY_TOP_K` (1000).
- Node names/qids and the induced edge set are fetched with TWO batched
  IN-list queries; targets outside the top-K are dropped in Rust.
- Cluster levels are computed over the summary (with `icebug-analytics`) →
  the high-level "top clusters" view falls out of the existing pipeline.
- The built graph is cached in `AppState.graph_cache` per session;
  `get_graph_link_indices` reuses it, so JSON node order always matches the
  Arrow binary payload.
- Measured on wikidata (766M edges, 91.6M nodes): **~13s for K=1000**, of
  which ~7s is reading the STRING name column. Hard-won perf facts:
  - `RETURN a, r, b` (Value::Node materialization) ≈ 400ms/query — never do
    this in bulk; scalar projections are 20×–400× cheaper.
  - Per-node prepared PK lookups: 20ms/query for scalars, 380ms/query when a
    STRING property is projected. Batched IN-list reads beat both by orders of
    magnitude.
- Verified end-to-end by the ignored test `summary_graph_builds_from_wikidata`
  (needs the local fixtures; see the test doc-comment for invocation).
- liblbug was bumped to 0.19.1 (crate + prebuilt) because wikidata.lbdb is
  storage format v43; 0.18.1 reads only v42.

Future: cache the built summary next to the DB so second opens are instant;
raise K once names stream lazily.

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
