// THE EDGE PICK'S SPATIAL INDEX — a uniform world-space grid over the cells each edge SEGMENT
// actually crosses.
//
// WHY. `pickEdgeAt` is a linear scan of EVERY displayed edge (43k at the "thicc" fixture, 148k at
// "massive"), and the dispatcher consults it for most pointer positions — a node hit is the rare
// case, so a pointer over empty stage pays the full scan. This narrows that to the handful of
// edges passing near the query point; the exact segment maths in `pickEdgeAt` then runs on the
// candidates only, so the ANSWER is unchanged by construction (the grid never decides a hit, only
// which edges are worth testing).
//
// SEGMENTS ARE RASTERIZED, NOT BOUNDING-BOXED. The obvious build — stamp each edge into every cell
// its AABB touches — is quadratic in the edge's length: one diagonal edge across a 128x128 lattice
// costs 16k stamps, and a graph with a few long edges indexes to something BIGGER than the array it
// was meant to replace (measured: a random-pair fixture at 15k/43k produced a mean candidate set of
// 49k, worse than the full scan). So each edge is walked cell by cell with an Amanatides-Woo DDA
// and stamped only into the cells it genuinely passes through — length/cell stamps instead of
// (length/cell)². Short edges, which is nearly all of them under a force layout, cost one or two.
//
// PARITY. The candidate set is a SUPERSET of every edge that could possibly hit, so
// `pickEdgeAt(candidates)` === `pickEdgeAt(full scan)`. The argument: if the query point p is
// within `radius` of edge E, then some point q ON E has |p - q| <= radius; q lies on the segment,
// so q's cell holds a stamp for E; and per axis |p.x - q.x| <= radius gives
// |floor(p.x/c) - floor(q.x/c)| <= ceil(radius/c) (because floor(a + b) <= floor(a) + ceil(b)), so
// that cell is inside the (2·reach + 1)² block the query reads with `reach = ceil(radius / cell)`.
// The caller passes
// the largest drawn half-width in world units as `radius`, so completeness is exact, not
// approximate. The full scan stays in cpuPicking.ts as both the fallback (no grid yet) and the
// test oracle — edgeGrid.test.ts runs the two against each other on random probes.
//
// CELL SIZE. `cell = max(extent) / ceil(sqrt(E / TARGET_PER_CELL))`, i.e. lay a square lattice
// over the world extent with about `E / TARGET_PER_CELL` cells, so a UNIFORM edge distribution
// puts ~TARGET_PER_CELL (24) edges in a cell and ~25x that in the 5x5 block a typical query reads.
// Force layouts are not uniform — the centre is denser than the rim — so the measured mean lands
// above the target and the tail (a query in the core) well above it; 24 is picked so that even a
// 5-10x density spike leaves the neighbourhood in the low hundreds, orders below the full scan at
// "massive". The lattice is clamped to [MIN_CELLS, MAX_CELLS] per axis so a degenerate extent
// cannot ask for one cell or for millions.
//
// WORLD SPACE, NOT SCREEN. Pan and zoom do not move a single world coordinate, so a camera
// gesture — the most common thing that happens while a pointer hovers — never invalidates the
// grid. Only a POSITION WRITE does (the kernel advancing, a band frame, a transition step, a
// surface swap); the owner (GraphView) marks it dirty there and rebuilds when the world is at
// rest. While the world is moving the caller falls back to the full scan, which is exactly what it
// does today, so the moving case can never regress.
//
// ZERO ALLOCATION PER QUERY: the build allocates (once per rebuild, which is once per settle), the
// query writes into a caller-held, grow-only `Int32Array` scratch.

import type { PickEdgeSpec } from './cpuPicking.ts'

/** Target mean edges per cell for a uniform distribution — see the header for the choice. */
export const TARGET_EDGES_PER_CELL = 24
const MIN_CELLS = 1
const MAX_CELLS = 512

export interface EdgeGrid {
  /** Cells per axis. */
  readonly cols: number
  readonly rows: number
  /** World extent the lattice covers. */
  readonly minX: number
  readonly minY: number
  /** World units per cell (square cells). */
  readonly cell: number
  /** CSR-style bucket offsets: cell c owns `items[starts[c] .. starts[c + 1])`. */
  readonly starts: Int32Array
  /** Edge indices (into the `edges` array the grid was built from), bucketed by cell. */
  readonly items: Int32Array
  /** How many edges the grid indexes (an edge appears in every cell its AABB touches). */
  readonly edgeCount: number
}

/** The empty grid — every query returns no candidates. Callers treat `null` as "no grid, scan". */
function clampCells(n: number): number {
  if (!Number.isFinite(n) || n < MIN_CELLS) return MIN_CELLS
  return Math.min(MAX_CELLS, Math.floor(n))
}

export interface BuildEdgeGridArgs {
  /** Edges in paint order — the same array `pickEdgeAt` scans. */
  edges: readonly PickEdgeSpec[]
  /** Dense interleaved WORLD node positions; `edge.source`/`edge.target` index into it. */
  positions: Float32Array
  /** Node count backing `positions` (entries past it are stale mirror tail). */
  nodeCount: number
  /** Override the per-cell target (tests). */
  targetPerCell?: number
}

/**
 * Build the grid. O(E) in two passes (count, then fill) into exactly two typed arrays — no
 * per-cell arrays, no Map. Returns null when there is nothing to index or the extent is
 * unusable, which the caller reads as "scan".
 */
export function buildEdgeGrid(args: BuildEdgeGridArgs): EdgeGrid | null {
  const { edges, positions, nodeCount } = args
  const e = edges.length
  if (e === 0 || nodeCount === 0) return null

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (let i = 0; i < nodeCount; i++) {
    const x = positions[2 * i]
    const y = positions[2 * i + 1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null

  const spanX = Math.max(maxX - minX, 1e-6)
  const spanY = Math.max(maxY - minY, 1e-6)
  const span = Math.max(spanX, spanY)
  const target = args.targetPerCell ?? TARGET_EDGES_PER_CELL
  const cellsPerAxis = clampCells(Math.ceil(Math.sqrt(Math.max(1, e / Math.max(1, target)))))
  const cell = span / cellsPerAxis
  if (!(cell > 0)) return null

  const cols = clampCells(Math.ceil(spanX / cell) + 1)
  const rows = clampCells(Math.ceil(spanY / cell) + 1)
  const cellCount = cols * rows

  // Pass 1: how many (cell, edge) stamps each cell owns. Pass 2: fill them. Both walk the same
  // rasterization, so the counts and the fill cannot disagree.
  const counts = new Int32Array(cellCount + 1)
  let stamps = 0
  for (let i = 0; i < e; i++) {
    const edge = edges[i]
    if (edge.source < 0 || edge.source >= nodeCount || edge.target < 0 || edge.target >= nodeCount) continue
    stamps += traverse(positions, edge.source, edge.target, minX, minY, cell, cols, rows, bucket => {
      counts[bucket] += 1
    })
  }

  // Prefix sum into the CSR starts.
  const starts = new Int32Array(cellCount + 1)
  let acc = 0
  for (let c = 0; c < cellCount; c++) {
    starts[c] = acc
    acc += counts[c]
  }
  starts[cellCount] = acc

  const cursor = counts
  cursor.fill(0)
  const items = new Int32Array(stamps)
  for (let i = 0; i < e; i++) {
    const edge = edges[i]
    if (edge.source < 0 || edge.source >= nodeCount || edge.target < 0 || edge.target >= nodeCount) continue
    traverse(positions, edge.source, edge.target, minX, minY, cell, cols, rows, bucket => {
      items[starts[bucket] + cursor[bucket]] = i
      cursor[bucket] += 1
    })
  }

  return { cols, rows, minX, minY, cell, starts, items, edgeCount: e }
}

function clampIndex(value: number, limit: number): number {
  if (!Number.isFinite(value) || value < 0) return 0
  const index = Math.floor(value)
  return index >= limit ? limit - 1 : index
}

/**
 * Amanatides-Woo grid traversal of the segment `source -> target`, calling `visit` once per cell
 * the segment passes through. Returns the number of cells visited (the caller's stamp count).
 *
 * The `guard` is not paranoia: floating-point tMax accumulation on a near-axis-aligned segment can
 * in principle stall, and a build that never terminates would take the whole frame with it. The
 * bound `cols + rows + 2` is the most cells any straight segment can cross.
 */
function traverse(
  positions: Float32Array,
  source: number,
  target: number,
  minX: number,
  minY: number,
  cell: number,
  cols: number,
  rows: number,
  visit: (bucket: number) => void,
): number {
  const gx0 = (positions[2 * source] - minX) / cell
  const gy0 = (positions[2 * source + 1] - minY) / cell
  const gx1 = (positions[2 * target] - minX) / cell
  const gy1 = (positions[2 * target + 1] - minY) / cell
  let cx = clampIndex(gx0, cols)
  let cy = clampIndex(gy0, rows)
  const ex = clampIndex(gx1, cols)
  const ey = clampIndex(gy1, rows)
  visit(cy * cols + cx)
  let visited = 1
  if (cx === ex && cy === ey) return visited

  const dx = gx1 - gx0
  const dy = gy1 - gy0
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  let tMaxX = stepX === 0 ? Infinity : (stepX > 0 ? cx + 1 - gx0 : gx0 - cx) / absX
  let tMaxY = stepY === 0 ? Infinity : (stepY > 0 ? cy + 1 - gy0 : gy0 - cy) / absY
  const tDeltaX = stepX === 0 ? Infinity : 1 / absX
  const tDeltaY = stepY === 0 ? Infinity : 1 / absY

  let guard = cols + rows + 2
  while (guard-- > 0) {
    if (tMaxX < tMaxY) {
      cx += stepX
      tMaxX += tDeltaX
    } else {
      cy += stepY
      tMaxY += tDeltaY
    }
    if (cx < 0 || cx >= cols || cy < 0 || cy >= rows) break
    visit(cy * cols + cx)
    visited += 1
    if (cx === ex && cy === ey) break
  }
  return visited
}

/**
 * Candidate edge indices for a world-space query point, written into `out` (grow it yourself —
 * `out.length` is the cap and a full buffer truncates). Reads the point's cell plus every cell
 * within `radius` world units, so a caller with a known maximum hit half-width passes it and gets
 * a provably complete candidate set.
 *
 * Returns how many entries of `out` are valid. Duplicates are possible (an edge stamped into two
 * of the visited cells appears twice); `pickEdgeAt` is idempotent over repeats, so they cost a
 * repeated test and nothing else.
 */
export function queryEdgeGrid(
  grid: EdgeGrid,
  x: number,
  y: number,
  radius: number,
  out: Int32Array,
): number {
  const { cols, rows, minX, minY, cell, starts, items } = grid
  // `ceil(radius / cell)` is exactly sufficient (see the header's completeness argument:
  // |a - b| <= r implies |floor(a/c) - floor(b/c)| <= ceil(r/c)); the `max(1, …)` floor is a
  // one-ring safety margin against float error right on a cell boundary, and costs 9 cells instead
  // of 1 in the common case where the hit radius is far smaller than a cell.
  const reach = Math.max(1, Math.ceil(radius / cell))
  const cx = Math.floor((x - minX) / cell)
  const cy = Math.floor((y - minY) / cell)
  const c0 = Math.max(0, cx - reach)
  const c1 = Math.min(cols - 1, cx + reach)
  const r0 = Math.max(0, cy - reach)
  const r1 = Math.min(rows - 1, cy + reach)
  let n = 0
  for (let r = r0; r <= r1; r++) {
    const rowBase = r * cols
    for (let c = c0; c <= c1; c++) {
      const bucket = rowBase + c
      const end = starts[bucket + 1]
      for (let i = starts[bucket]; i < end; i++) {
        if (n >= out.length) return n
        out[n] = items[i]
        n += 1
      }
    }
  }
  return n
}
