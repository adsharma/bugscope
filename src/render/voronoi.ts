// Voronoi community overlay — the Nature Sci Rep 2024 visualization
// (Molnár, Horvát & Ercsey-Ravasz, "Community detection in directed weighted
// networks using Voronoi partitioning", s41598-024-58624-4), read onto our
// renderer: every displayed entity claims the region of the plane closer to it
// than to any other (a geometric Voronoi diagram over the laid-out positions),
// each cell is tinted with its entity's community colour at low alpha, cell
// boundaries are stroked faintly, and each community's GENERATOR node — its
// highest-PageRank member, in our data the paper's "local relative density"
// pick — is ringed.
//
// WHY SCREEN SPACE. The diagram is recomputed from the projected positions on
// every painted frame. That sounds wasteful and is deliberate: the layout moves
// almost every frame while the kernel runs, a screen-space Delaunay of the
// summary scale (~1–2k sites) is ~1–2ms, d3-delaunay clips cells to the
// viewport for free, and caching world-space polygons would need a second
// clip/transform pass per frame anyway. render() only runs on wake — parked
// frames cost nothing.

import { Delaunay } from 'd3-delaunay'

export interface VoronoiEntity {
  /** Screen-space position. */
  readonly x: number
  readonly y: number
  /** Community colour as a CSS color string, or null to skip the entity. */
  readonly color: string | null
  /** Generator nodes are ringed after the fills. */
  readonly generator: boolean
}

export interface VoronoiPaintOptions {
  width: number
  height: number
  /** Cell fill alpha (paper look: a whisper of colour under the graph). */
  fillAlpha?: number
  /** Cell boundary stroke alpha. */
  strokeAlpha?: number
  /** Ring radius for generator nodes, in CSS pixels. */
  generatorRingRadius?: number
}

const DEFAULTS = {
  fillAlpha: 0.16,
  strokeAlpha: 0.28,
  generatorRingRadius: 7,
} satisfies Partial<VoronoiPaintOptions>

/**
 * Paint one Voronoi frame. Synchronous, allocates the Delaunay + cell polygons
 * for this frame only; nothing is cached between calls.
 *
 * Degenerate inputs (fewer than 2 sites, zero-size viewport) paint nothing:
 * one site has no cell structure and zero sites have nothing to draw.
 */
export function paintVoronoi(
  ctx: CanvasRenderingContext2D,
  entities: readonly VoronoiEntity[],
  options: VoronoiPaintOptions,
): void {
  const { width, height } = options
  const fillAlpha = options.fillAlpha ?? DEFAULTS.fillAlpha
  const strokeAlpha = options.strokeAlpha ?? DEFAULTS.strokeAlpha
  const ringRadius = options.generatorRingRadius ?? DEFAULTS.generatorRingRadius

  const points = entities.filter(entity => (
    Number.isFinite(entity.x) && Number.isFinite(entity.y)
    && entity.x >= -width && entity.x <= 2 * width
    && entity.y >= -height && entity.y <= 2 * height
  ))
  if (points.length < 2 || width <= 0 || height <= 0) return

  // Flat coordinate array — d3-delaunay accepts any ArrayLike pair source.
  const coords = new Float64Array(points.length * 2)
  for (let index = 0; index < points.length; index += 1) {
    coords[2 * index] = points[index].x
    coords[2 * index + 1] = points[index].y
  }
  const delaunay = new Delaunay(coords)
  const voronoi = delaunay.voronoi([0, 0, width, height])

  ctx.save()
  ctx.beginPath()
  // Fills first, boundaries second, so strokes sit on top of adjacent fills.
  for (let index = 0; index < points.length; index += 1) {
    const entity = points[index]
    if (!entity.color) continue
    const cell = voronoi.cellPolygon(index)
    if (!cell) continue
    ctx.moveTo(cell[0][0], cell[0][1])
    for (let corner = 1; corner < cell.length; corner += 1) {
      ctx.lineTo(cell[corner][0], cell[corner][1])
    }
    ctx.closePath()
    ctx.fillStyle = entity.color
    ctx.globalAlpha = fillAlpha
    ctx.fill()
    ctx.globalAlpha = strokeAlpha
    ctx.lineWidth = 1
    ctx.strokeStyle = entity.color
    ctx.stroke()
  }

  if (ringRadius > 0) {
    ctx.globalAlpha = 0.9
    ctx.lineWidth = 2
    ctx.strokeStyle = '#111111'
    for (let index = 0; index < points.length; index += 1) {
      const entity = points[index]
      if (!entity.generator) continue
      ctx.beginPath()
      ctx.arc(entity.x, entity.y, ringRadius, 0, Math.PI * 2)
      ctx.stroke()
    }
  }
  ctx.restore()
}

/**
 * Generator selection: for each community, the member with the best (smallest)
 * PageRank rank value. Entities without a community colour can still be a
 * community's best member but never render a ring on their own — the caller
 * decides what a generator means by passing `generator` flags; this helper is
 * the shared policy for "highest PageRank per community" over ranked input.
 */
export function pickGeneratorIds(
  members: readonly { id: string; community?: number; pageRank?: number }[],
): Set<string> {
  const bestByCommunity = new Map<number, { id: string; rank: number }>()
  for (const member of members) {
    if (member.community === undefined || member.pageRank === undefined) continue
    const incumbent = bestByCommunity.get(member.community)
    if (!incumbent || member.pageRank < incumbent.rank) {
      bestByCommunity.set(member.community, { id: member.id, rank: member.pageRank })
    }
  }
  return new Set([...bestByCommunity.values()].map(entry => entry.id))
}
