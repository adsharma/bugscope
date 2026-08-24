# The Voronoi Community Overlay

The Nature Sci Rep 2024 visualization (Molnár, Horvát & Ercsey-Ravasz,
"Community detection in directed weighted networks using Voronoi partitioning",
doi:10.1038/s41598-024-58624-4) read onto BugScope, plus the node layer the
paper's figures have and our coarse views lacked.

## Feature 1 — pinned top-PageRank nodes at every altitude

Before: plateau views showed ONLY cluster discs; real nodes appeared only at
the leaf rung. Now `buildClusterLevelGraph(..., { pinnedNodeCount })` appends
the top-PageRank real nodes to any ladder level view:

- stamped with their community at that level (`colorKey:
  cluster:{level}:{id}`) so they take exactly their disc's palette colour;
- original links between pinned nodes are kept;
- one membership link per pin to its parent disc keeps them placed in the
  force layout (otherwise they drift free of their community);
- opt-in (`App` passes `PINNED_PAGERANK_NODES = 250`) and inert without
  PageRank data, so unranked databases render byte-for-byte as before;
- deliberately NOT in band unions or drill views: a band union concatenates
  two level views and duplicate ids would break it; drills are focused
  subtrees where global pins make no sense.

## Feature 2 — the Voronoi cell underlay

`src/render/voronoi.ts` paints, on a new bottom canvas layer (`voronoi`,
under both GL canvases):

- a geometric Voronoi diagram over the projected screen positions of every
  displayed entity (d3-delaunay, ~1–2ms at summary scale);
- each cell filled with its entity's community colour at low alpha, boundary
  stroked faintly — the paper's tinted partition;
- each community's GENERATOR ringed: its best-PageRank member
  (`pickGeneratorIds`), our stand-in for the paper's local-relative-density
  generator selection.

Recomputed per painted frame from live positions (the layout moves almost
every frame; parked frames cost nothing). The renderer owns only the layer +
lifecycle (`setVoronoiPainter`); the APP owns content via a closure installed
by GraphView — same boundary reasoning as the PickCache callbacks.

Toggle: header "Voronoi" button (data mode only), state in App.

## Tests

- `src/graph/clusterLevelGraph.test.ts` — pinned-node block: inertness,
  pin selection + community colouring, membership links, orphan skipping.
- `src/render/voronoi.test.ts` — generator policy (pixel path needs a real
  2D context and is exercised in the browser).
